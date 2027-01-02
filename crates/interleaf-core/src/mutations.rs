//! Single-source-of-truth 2-way GUI <-> `.leaf` plain-text mutations, diagnostic quick-fixes,
//! chapter/book scoped script slicing/splicing, passage touch history, and chain-hop lookups.
//!
//! Zero external crates (`std` only), exposed identically to Web/Worker/CLI via WASM and to
//! native iOS via C-FFI so host clients never duplicate `.leaf` text manipulation logic.

use crate::json::{parse_json, push_json_escaped, push_json_opt_str, push_json_usize, JsonVal};
use crate::parser::{
    canonical_mark_style, decode_actor_wire_full, format_actor, format_document,
    is_placeholder_actor, parse_actor_wire_prefix, parse_document, parsed_document_from_json,
    ActorKind, Artifact, Blame, DocHeader, ParsedDocument,
};
use crate::query::{
    evaluate_query_with_index, lift_query, parse_top_level_query, parse_where_ast, CompareOp,
    CorpusIndex, RhsValue, WhereAst,
};
use crate::refs::{
    book_matches_section, expand_ref_to_verses, human_ref_label, lookup_book, parse_ref,
    ref_overlaps, ParsedRef, BOOKS,
};
use crate::workspace::{
    combine_documents_to_source, normalize_tag, order_document, serialize_document,
    tag_from_filename, CombineOptions, LeafSourceFile, OrderMode,
};
use std::collections::{BTreeMap, BTreeSet, HashSet};

fn split_lines_owned(source: &str) -> Vec<String> {
    source
        .replace("\r\n", "\n")
        .split('\n')
        .map(str::to_string)
        .collect()
}

/// Splits a trailing `[meta, ...]` suffix from a single `.leaf` statement line while respecting
/// double-quoted strings so `[bracketed text]` inside notes/quotes never triggers metadata parsing.
pub fn split_trailing_bracket(line: &str) -> (String, String) {
    let trimmed = line.trim();
    if !trimmed.ends_with(']') {
        return (trimmed.to_string(), String::new());
    }
    let bytes = trimmed.as_bytes();
    let mut in_quote = false;
    let mut open_idx: Option<usize> = None;
    let mut i = 0;
    while i + 1 < bytes.len() {
        let ch = bytes[i];
        if ch == b'\\' {
            i += 2;
            continue;
        }
        if ch == b'"' {
            in_quote = !in_quote;
        } else if !in_quote && ch == b'[' {
            open_idx = Some(i);
        }
        i += 1;
    }
    let Some(idx) = open_idx else {
        return (trimmed.to_string(), String::new());
    };
    if in_quote {
        return (trimmed.to_string(), String::new());
    }
    (
        trimmed[..idx].trim().to_string(),
        trimmed[idx..].to_string(),
    )
}

/// Splits a `.leaf` statement line into `(indent, body, bracket, comment_suffix)` so mutations
/// preserve both trailing `[meta]` brackets and trailing inline `# comments`.
fn split_statement_parts(line: &str) -> (&str, String, String, String) {
    let indent_len = line
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    let indent = &line[..indent_len];
    let rest = &line[indent_len..];
    let (code_part, inline_comment) = crate::parser::split_inline_comment(rest);
    let (body, bracket) = split_trailing_bracket(code_part);
    let comment_suffix = match inline_comment {
        Some(c) => format!(" {c}"),
        None => String::new(),
    };
    (indent, body, bracket, comment_suffix)
}

/// Quote-aware comma splitter for `[meta, ...]` contents (preserves commas inside `plan "A, B"`).
fn split_meta_csv(inner: &str) -> Vec<&str> {
    let bytes = inner.as_bytes();
    let mut parts = Vec::new();
    let mut in_quote = false;
    let mut escaped = false;
    let mut start = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        if in_quote {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_quote = false;
            }
            continue;
        }
        if b == b'"' {
            in_quote = true;
        } else if b == b',' {
            let seg = inner[start..i].trim();
            if !seg.is_empty() {
                parts.push(seg);
            }
            start = i + 1;
        }
    }
    let tail = inner[start..].trim();
    if !tail.is_empty() {
        parts.push(tail);
    }
    parts
}

fn source_header_date(source: &str) -> Option<&str> {
    for raw in source.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if line.starts_with('@')
            || crate::parser::draft_fence_open_col0(line).is_some()
            || line.starts_with("chain ")
            || line.starts_with("rule ")
        {
            break;
        }
        if !line.starts_with(' ')
            && !line.starts_with('\t')
            && trimmed.len() > 5
            && trimmed.as_bytes()[..5].eq_ignore_ascii_case(b"date ")
        {
            let rest = trimmed[5..].trim();
            if is_valid_iso_date(rest) {
                return Some(rest);
            }
        }
    }
    None
}

/// Normalizes a user-entered human author name into a `.leaf`-valid human actor ID
/// while preserving real-name spacing, casing, apostrophes, periods, `&`, `,`, and Unicode letters.
///
/// Examples:
/// - `"Dylan Shade"` -> `"Dylan Shade"`
/// - `"  human:Dylan   Shade  "` -> `"Dylan Shade"`
/// - `"human:\"Dylan Shade\""` -> `"Dylan Shade"`
/// - `"C. S. Lewis"` -> `"C. S. Lewis"`
/// - `"Flannery O'Connor"` -> `"Flannery O'Connor"`
/// - `"dylan"` -> `"dylan"`
pub fn sanitize_author_slug(raw: &str) -> String {
    let trimmed = raw.trim();
    let unwrapped = trimmed
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(trimmed)
        .trim();
    let without_prefix = if unwrapped.len() >= 6
        && unwrapped.is_char_boundary(6)
        && unwrapped[..6].eq_ignore_ascii_case("human:")
    {
        unwrapped[6..].trim()
    } else {
        unwrapped
    };
    let clean_raw = without_prefix
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(without_prefix)
        .trim();

    let mut out = String::new();
    let mut prev_space = true;
    for ch in clean_raw.chars() {
        if ch.is_alphanumeric() {
            out.push(ch);
            prev_space = false;
        } else if matches!(ch, '.' | '_' | '-' | '\'' | '\u{2019}' | '&' | ',') {
            out.push(ch);
            prev_space = false;
        } else if ch.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        }
    }
    let trimmed_out = out.trim_matches(|c: char| {
        c.is_whitespace() || matches!(c, '-' | '_' | ',' | '&')
    });
    let capped: String = trimmed_out.chars().take(48).collect();
    let final_str = capped.trim_end();
    if !final_str.chars().any(char::is_alphanumeric) {
        return String::new();
    }
    final_str.to_string()
}

fn split_inline_comment(line: &str) -> (&str, &str) {
    let bytes = line.as_bytes();
    let mut in_quote = false;
    let mut prev = b' ';
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'"' && prev != b'\\' {
            in_quote = !in_quote;
        } else if b == b'#' && !in_quote {
            let next = bytes.get(i + 1).copied();
            if (i == 0 || prev.is_ascii_whitespace())
                && matches!(next, None | Some(b' ') | Some(b'\t') | Some(b'#'))
            {
                return (line[..i].trim_end(), &line[i..]);
            }
        }
        prev = b;
    }
    (line.trim_end(), "")
}

fn bracket_has_explicit_by(bracket: &str) -> bool {
    let inner = bracket
        .trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim();
    if inner.is_empty() {
        return false;
    }
    let bytes = inner.as_bytes();
    let mut in_quote = false;
    let mut prev = b' ';
    let mut start = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        if b == b'"' && prev != b'\\' {
            in_quote = !in_quote;
        } else if b == b',' && !in_quote {
            let seg = inner[start..i].trim().to_ascii_lowercase();
            if seg.starts_with("by ") || seg.starts_with("by\t") {
                return true;
            }
            start = i + 1;
        }
        prev = b;
    }
    let tail = inner[start..].trim().to_ascii_lowercase();
    tail.starts_with("by ") || tail.starts_with("by\t")
}

fn stamp_line_explicit_by(line: &str, actor: &str) -> String {
    let indent_len = line
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    let indent = &line[..indent_len];
    let (code_part, comment_part) = split_inline_comment(&line[indent_len..]);
    if code_part.trim().is_empty() {
        return line.to_string();
    }
    let (body, bracket) = split_trailing_bracket(code_part);
    if !bracket.is_empty() && bracket_has_explicit_by(&bracket) {
        return line.to_string();
    }
    let wire_actor = format_actor(actor);
    let updated_code = if bracket.is_empty() {
        format!("{indent}{body} [by {wire_actor}]")
    } else {
        let inner = bracket
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim();
        if inner.is_empty() {
            format!("{indent}{body} [by {wire_actor}]")
        } else {
            format!("{indent}{body} [{inner}, by {wire_actor}]")
        }
    };
    if comment_part.is_empty() {
        updated_code
    } else {
        format!("{updated_code} {comment_part}")
    }
}

/// Updates (or inserts / clears) the top-level `title "..."` header directive without
/// touching any annotations, comments, or provenance metadata.
pub fn update_document_title(source: &str, title: &str) -> String {
    let clean = title.replace(['\r', '\n'], " ").trim().to_string();
    let mut lines = split_lines_owned(source);

    let mut insert_at = 0usize;
    let mut seen_header_directive = false;
    for (idx, line) in lines.iter_mut().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with('@')
            || crate::parser::draft_fence_open_col0(line).is_some()
            || trimmed.starts_with("chain ")
            || trimmed.starts_with("rule ")
        {
            break;
        }
        if trimmed
            .as_bytes()
            .get(..5)
            .is_some_and(|b| b.eq_ignore_ascii_case(b"title"))
            && trimmed
                .as_bytes()
                .get(5)
                .is_some_and(u8::is_ascii_whitespace)
        {
            if clean.is_empty() {
                lines.remove(idx);
                return lines.join("\n");
            }
            let escaped = escape_leaf_quoted(&clean);
            let (_, comment) = split_inline_comment(line);
            *line = if comment.is_empty() {
                format!("title \"{escaped}\"")
            } else {
                format!("title \"{escaped}\" {comment}")
            };
            return lines.join("\n");
        }
        if !seen_header_directive {
            if trimmed.starts_with('#') {
                insert_at = idx + 1;
            } else if !trimmed.is_empty() {
                seen_header_directive = true;
            }
        }
    }

    if clean.is_empty() {
        return source.to_string();
    }
    let escaped = escape_leaf_quoted(&clean);
    let title_line = format!("title \"{escaped}\"");
    if lines.len() == 1 && lines[0].is_empty() {
        return format!("{title_line}\n");
    }
    let next_is_body = lines.get(insert_at).is_some_and(|l| {
        let t = l.trim();
        t.starts_with('@')
            || crate::parser::draft_fence_open_col0(l).is_some()
            || t.starts_with("chain ")
            || t.starts_with("rule ")
    });
    lines.insert(insert_at, title_line);
    if next_is_body {
        lines.insert(insert_at + 1, String::new());
    }
    lines.join("\n")
}

/// Updates the top-level `by <actor>` header while protecting heirloom provenance:
/// whenever an existing non-placeholder author (`by human:dad`) owns unmarked statements,
/// chains, or rules, those lines are stamped with `[by <prior_actor>]` BEFORE changing the
/// header so inherited study entries are never silently re-attributed to the new custodian.
pub fn update_human_header_actor(source: &str, actor: &str) -> String {
    let next_decoded = decode_actor_wire_full(actor.trim());
    let next_actor = next_decoded.as_ref();
    if next_actor.is_empty() {
        return source.to_string();
    }
    let next_wire = format_actor(next_actor);
    let doc = parse_document(source);
    let old_actor = doc.header.by.as_deref();
    if old_actor == Some(next_actor) {
        return source.to_string();
    }

    let mut lines = split_lines_owned(source);
    if let Some(prev) = old_actor {
        if !is_placeholder_actor(prev) {
            let mut inherited_lines: BTreeSet<usize> = BTreeSet::new();
            for a in &doc.artifacts {
                match a {
                    Artifact::Mark { line, blame, .. }
                    | Artifact::Note { line, blame, .. }
                    | Artifact::Read { line, blame, .. }
                        if blame.by == prev =>
                    {
                        inherited_lines.insert(*line);
                    }
                    Artifact::Xref {
                        line,
                        blame,
                        from_chain,
                        ..
                    } if !from_chain && blame.by == prev => {
                        inherited_lines.insert(*line);
                    }
                    _ => {}
                }
            }
            for c in &doc.chains {
                if c.blame.by == prev {
                    inherited_lines.insert(c.line);
                }
            }
            for r in &doc.rules {
                if r.blame.by == prev {
                    inherited_lines.insert(r.line);
                }
            }
            for ln in inherited_lines {
                let idx = ln.saturating_sub(1);
                if let Some(target) = lines.get_mut(idx) {
                    *target = stamp_line_explicit_by(target, prev);
                }
            }
        }
    }

    for line in &mut lines {
        let trimmed = line.trim();
        if trimmed.starts_with('@')
            || crate::parser::draft_fence_open_col0(line).is_some()
            || trimmed.starts_with("chain ")
            || trimmed.starts_with("rule ")
        {
            break;
        }
        if trimmed.as_bytes().get(..2).is_some_and(|b| b.eq_ignore_ascii_case(b"by"))
            && trimmed.as_bytes().get(2).is_some_and(u8::is_ascii_whitespace)
        {
            let (_, comment) = split_inline_comment(line);
            *line = if comment.is_empty() {
                format!("by {next_wire}")
            } else {
                format!("by {next_wire} {comment}")
            };
            return lines.join("\n");
        }
    }
    lines.insert(0, format!("by {next_wire}"));
    lines.join("\n")
}

pub fn insert_into_ref_block(source: &str, ref_str: &str, stmt: &str) -> String {
    let mut lines = split_lines_owned(source);
    let block_header = format!("@{ref_str}");
    for i in 0..lines.len() {
        if lines[i].trim() == block_header {
            let mut j = i + 1;
            let mut first_trailing_draft_idx: Option<usize> = None;
            let mut in_draft: Option<(usize, usize)> = None;
            let mut in_note_indent: Option<usize> = None;
            while j < lines.len() {
                let cur = &lines[j];
                if let Some((open_ind, min_c)) = in_draft {
                    if crate::parser::is_draft_fence_close_with(cur, open_ind, min_c) {
                        in_draft = None;
                    }
                    j += 1;
                    continue;
                }
                if cur.trim().is_empty() {
                    let mut peek = j + 1;
                    while peek < lines.len() && lines[peek].trim().is_empty() {
                        peek += 1;
                    }
                    if peek < lines.len() && (lines[peek].starts_with(' ') || lines[peek].starts_with('\t')) {
                        if let Some(ni) = in_note_indent {
                            let peek_ind = lines[peek].len() - lines[peek].trim_start().len();
                            if peek_ind <= ni {
                                in_note_indent = None;
                            }
                        }
                        j = peek;
                        continue;
                    }
                    break;
                }
                if cur.starts_with(' ') || cur.starts_with('\t') {
                    let ind = cur.len() - cur.trim_start().len();
                    let trimmed = cur.trim();
                    if let Some(ni) = in_note_indent {
                        if ind > ni {
                            first_trailing_draft_idx = None;
                            j += 1;
                            continue;
                        }
                        in_note_indent = None;
                    }
                    if let Some((oi, colons, _)) = crate::parser::draft_fence_open(cur) {
                        if first_trailing_draft_idx.is_none() {
                            first_trailing_draft_idx = Some(j);
                        }
                        in_draft = Some((oi, colons));
                        j += 1;
                        continue;
                    }
                    first_trailing_draft_idx = None;
                    if trimmed.starts_with("note:") {
                        in_note_indent = Some(ind);
                    }
                    j += 1;
                } else {
                    break;
                }
            }
            if let Some(draft_idx) = first_trailing_draft_idx {
                let mut insert_at = draft_idx;
                while insert_at > i + 1 && lines[insert_at - 1].trim().is_empty() {
                    insert_at -= 1;
                }
                lines.insert(insert_at, stmt.to_string());
            } else {
                lines.insert(j, stmt.to_string());
            }
            return lines.join("\n");
        }
    }
    let new_block = format!("{block_header}\n{stmt}");
    append_top_level_block_above_trailing_drafts(source, &new_block)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct DraftSpan {
    open_line: usize,
    open_indent: usize,
}

fn scan_draft_blocks(lines: &[&str]) -> Vec<DraftSpan> {
    let mut out = Vec::new();
    let mut draft_fence: Option<(usize, usize, usize)> = None;
    let mut in_note: Option<usize> = None;

    for (idx, raw) in lines.iter().enumerate() {
        let line_num = idx + 1;
        if let Some((open_line, open_indent, min_colons)) = draft_fence {
            if crate::parser::is_draft_fence_close_with(raw, open_indent, min_colons) {
                out.push(DraftSpan { open_line, open_indent });
                draft_fence = None;
            }
            continue;
        }
        let trimmed = raw.trim();
        let indent = raw.len() - raw.trim_start().len();

        if let Some(note_indent) = in_note {
            if trimmed.is_empty() {
                let next_indent = lines[idx + 1..]
                    .iter()
                    .find(|l| !l.trim().is_empty())
                    .map(|l| l.len() - l.trim_start().len())
                    .unwrap_or(0);
                if next_indent > note_indent {
                    continue;
                }
                in_note = None;
                continue;
            }
            if indent > note_indent {
                continue;
            }
            in_note = None;
        }

        if let Some((open_indent, colons, _)) = crate::parser::draft_fence_open(raw) {
            draft_fence = Some((line_num, open_indent, colons));
            continue;
        }

        if indent > 0 && trimmed.starts_with("note:") {
            in_note = Some(indent);
        }
    }

    if let Some((open_line, open_indent, _)) = draft_fence {
        out.push(DraftSpan { open_line, open_indent });
    }
    out
}

fn last_valid_artifact_end_line(doc: &ParsedDocument) -> Option<usize> {
    let mut max_line: Option<usize> = None;
    let mut bump = |ln: usize| {
        if ln > 0 {
            max_line = Some(max_line.map_or(ln, |cur| cur.max(ln)));
        }
    };
    for a in &doc.artifacts {
        match a {
            Artifact::Note { end_line, .. } => bump(*end_line),
            Artifact::Mark { line, .. }
            | Artifact::Xref { line, .. }
            | Artifact::Read { line, .. } => bump(*line),
        }
    }
    for c in &doc.chains {
        bump(c.end_line);
    }
    for r in &doc.rules {
        bump(r.end_line);
    }
    max_line
}

fn is_header_directive_line(trimmed: &str) -> bool {
    let low = trimmed.to_ascii_lowercase();
    low.starts_with("title ")
        || low.starts_with("v11n ")
        || low.starts_with("by ")
        || low.starts_with("date ")
        || low.starts_with("translation ")
        || low.starts_with("status ")
}

fn trailing_top_level_draft_start_idx(source: &str, lines: &[String]) -> Option<usize> {
    let doc = parse_document(source);
    let last_valid = last_valid_artifact_end_line(&doc).unwrap_or(0);
    let line_refs: Vec<&str> = lines.iter().map(String::as_str).collect();
    let drafts = scan_draft_blocks(&line_refs);

    let mut split_idx: Option<usize> = None;
    for d in drafts {
        if d.open_line <= last_valid {
            continue;
        }
        let open_idx = d.open_line - 1;
        if d.open_indent == 0 {
            split_idx = Some(open_idx);
            break;
        }
        let mut up = open_idx;
        let mut owner_ref_idx: Option<usize> = None;
        while up > 0 {
            up -= 1;
            let ln = &lines[up];
            if !ln.starts_with(' ') && !ln.starts_with('\t') && !ln.trim().is_empty() {
                if ln.starts_with('@') {
                    owner_ref_idx = Some(up);
                }
                break;
            }
        }
        if let Some(ref_idx) = owner_ref_idx {
            if ref_idx + 1 > last_valid {
                split_idx = Some(ref_idx);
                break;
            }
        }
    }

    let mut idx = split_idx?;
    while idx > last_valid {
        let prev = lines[idx - 1].trim();
        if prev.starts_with('#') {
            idx -= 1;
        } else {
            break;
        }
    }
    Some(idx)
}

fn append_top_level_block_above_trailing_drafts(source: &str, new_block: &str) -> String {
    let lines = split_lines_owned(source);
    let block_trimmed = new_block.trim_end_matches('\n');
    if let Some(split_idx) = trailing_top_level_draft_start_idx(source, &lines) {
        let mut before_end = split_idx;
        while before_end > 0 && lines[before_end - 1].trim().is_empty() {
            before_end -= 1;
        }
        let mut after_end = lines.len();
        while after_end > split_idx && lines[after_end - 1].trim().is_empty() {
            after_end -= 1;
        }
        let after_part = lines[split_idx..after_end].join("\n");
        if before_end == 0 {
            format!("{block_trimmed}\n\n{after_part}\n")
        } else {
            let before_part = lines[..before_end].join("\n");
            format!("{before_part}\n\n{block_trimmed}\n\n{after_part}\n")
        }
    } else {
        let base = source.trim_end();
        if base.is_empty() {
            format!("{block_trimmed}\n")
        } else {
            format!("{base}\n\n{block_trimmed}\n")
        }
    }
}

/// Target cursor & line anchor when jumping to the most recent note in a `.leaf` buffer.
/// When trailing draft block(s) (`::: ... :::` or draft-only `@REF` blocks) sit at the bottom,
/// anchors just beneath the last valid artifact (and strictly above the trailing draft(s)) so
/// drafts stay beneath while Recent lands directly below the latest valid study entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RecentAnchor {
    pub utf16_offset: usize,
    pub line: usize,
    pub has_trailing_drafts: bool,
}

impl RecentAnchor {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(64);
        out.push_str("{\"utf16Offset\":");
        push_json_usize(&mut out, self.utf16_offset);
        out.push_str(",\"line\":");
        push_json_usize(&mut out, self.line);
        out.push_str(",\"hasTrailingDrafts\":");
        out.push_str(if self.has_trailing_drafts { "true" } else { "false" });
        out.push('}');
        out
    }
}

pub fn recent_anchor(source: &str) -> RecentAnchor {
    if source.is_empty() {
        return RecentAnchor {
            utf16_offset: 0,
            line: 1,
            has_trailing_drafts: false,
        };
    }

    let mut raw_lines: Vec<&str> = Vec::new();
    let mut line_starts_utf16: Vec<usize> = Vec::new();
    let mut line_ends_utf16: Vec<usize> = Vec::new();
    let mut utf16_pos = 0usize;
    for seg in source.split('\n') {
        let trimmed_cr = seg.strip_suffix('\r').unwrap_or(seg);
        let seg_len = trimmed_cr.encode_utf16().count();
        line_starts_utf16.push(utf16_pos);
        line_ends_utf16.push(utf16_pos + seg_len);
        raw_lines.push(trimmed_cr);
        utf16_pos += seg.encode_utf16().count() + 1;
    }
    let total_utf16 = source.encode_utf16().count();

    let doc = parse_document(source);
    let last_valid = last_valid_artifact_end_line(&doc);
    let drafts = scan_draft_blocks(&raw_lines);
    let min_after = last_valid.unwrap_or(0);
    let first_trailing = drafts.iter().find(|d| d.open_line > min_after);

    let Some(first_draft) = first_trailing else {
        return RecentAnchor {
            utf16_offset: total_utf16,
            line: raw_lines.len().max(1),
            has_trailing_drafts: false,
        };
    };

    if let Some(valid_line) = last_valid {
        if raw_lines.get(valid_line).is_some_and(|l| l.trim().is_empty()) {
            return RecentAnchor {
                utf16_offset: line_starts_utf16[valid_line],
                line: valid_line + 1,
                has_trailing_drafts: true,
            };
        }
        return RecentAnchor {
            utf16_offset: line_ends_utf16[valid_line - 1],
            line: valid_line,
            has_trailing_drafts: true,
        };
    }

    // No valid artifacts/chains/rules anywhere in the buffer: land just beneath the header
    // (or at offset 0 if there is no header before the first draft).
    let mut last_header_line: Option<usize> = None;
    for idx in 0..first_draft.open_line.saturating_sub(1) {
        let trimmed = raw_lines[idx].trim();
        if !raw_lines[idx].starts_with(' ')
            && !raw_lines[idx].starts_with('\t')
            && is_header_directive_line(trimmed)
        {
            last_header_line = Some(idx + 1);
        }
    }
    if let Some(hdr_line) = last_header_line {
        if raw_lines.get(hdr_line).is_some_and(|l| l.trim().is_empty()) {
            return RecentAnchor {
                utf16_offset: line_starts_utf16[hdr_line],
                line: hdr_line + 1,
                has_trailing_drafts: true,
            };
        }
        return RecentAnchor {
            utf16_offset: line_ends_utf16[hdr_line - 1],
            line: hdr_line,
            has_trailing_drafts: true,
        };
    }

    RecentAnchor {
        utf16_offset: 0,
        line: 1,
        has_trailing_drafts: true,
    }
}

fn is_valid_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    if !b[0..4].iter().all(|c| c.is_ascii_digit())
        || !b[5..7].iter().all(|c| c.is_ascii_digit())
        || !b[8..10].iter().all(|c| c.is_ascii_digit())
    {
        return false;
    }
    let month: u32 = s[5..7].parse().unwrap_or(0);
    let day: u32 = s[8..10].parse().unwrap_or(0);
    (1..=12).contains(&month) && (1..=31).contains(&day)
}

/// Appends `[date YYYY-MM-DD]` (or `, date YYYY-MM-DD` inside an existing `[...]`) onto a
/// completed `.leaf` statement line (`mark`, `xref`, `note`, `note:`) inside an `@REF` block
/// when the line parses cleanly and has no existing explicit or verified date.
///
fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if is_leap_year(y) { 29 } else { 28 },
        _ => 0,
    }
}

fn parse_iso_ymd(iso: &str) -> Option<(i32, u32, u32)> {
    let bytes = iso.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let y: i32 = iso[0..4].parse().ok()?;
    let m: u32 = iso[5..7].parse().ok()?;
    let d: u32 = iso[8..10].parse().ok()?;
    if !(1900..=2199).contains(&y) || !(1..=12).contains(&m) || d == 0 || d > days_in_month(y, m) {
        return None;
    }
    Some((y, m, d))
}

fn shift_iso_days(today_iso: &str, delta_days: i32) -> Option<String> {
    let (mut y, mut m, mut d) = parse_iso_ymd(today_iso)?;
    if delta_days < 0 {
        for _ in 0..(-delta_days) {
            if d > 1 {
                d -= 1;
            } else if m > 1 {
                m -= 1;
                d = days_in_month(y, m);
            } else {
                y -= 1;
                m = 12;
                d = 31;
            }
        }
    } else {
        for _ in 0..delta_days {
            if d < days_in_month(y, m) {
                d += 1;
            } else if m < 12 {
                m += 1;
                d = 1;
            } else {
                y += 1;
                m = 1;
                d = 1;
            }
        }
    }
    if !(1900..=2199).contains(&y) {
        return None;
    }
    Some(format!("{y:04}-{m:02}-{d:02}"))
}

fn parse_month_name(tok: &str) -> Option<u32> {
    let clean = tok.trim().trim_end_matches('.').to_ascii_lowercase();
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

fn parse_day_token(tok: &str) -> Option<u32> {
    let s = tok.trim().trim_end_matches(',');
    let low = s.to_ascii_lowercase();
    let digits = low
        .strip_suffix("st")
        .or_else(|| low.strip_suffix("nd"))
        .or_else(|| low.strip_suffix("rd"))
        .or_else(|| low.strip_suffix("th"))
        .unwrap_or(&low);
    if digits.is_empty() || digits.len() > 2 || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits.parse().ok()
}

fn format_checked_ymd(y: i32, m: u32, d: u32) -> Option<String> {
    if !(1900..=2199).contains(&y) || !(1..=12).contains(&m) || d == 0 || d > days_in_month(y, m) {
        return None;
    }
    Some(format!("{y:04}-{m:02}-{d:02}"))
}

/// Resolves a strictly unambiguous human date shorthand into canonical `YYYY-MM-DD`:
/// - `today`, `now`, `yesterday`
/// - ISO-order dates with `/`, `.`, or unpadded `-` (`2026/12/18`, `2026.12.18`, `2026-1-5`)
/// - Unambiguous month-name dates (`Dec 14`, `Dec 14, 2026`, `14 Dec`, `14 Dec 2026`, `December 14th`)
/// Intentionally rejects ambiguous numeric slash dates (`04/05/2026`) and relative weekday NLP.
pub fn resolve_natural_date(raw: &str, today_iso: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    if parse_iso_ymd(s).is_some() {
        return Some(s.to_string());
    }
    let (ty, _, _) = parse_iso_ymd(today_iso)?;
    let low = s.to_ascii_lowercase();
    if low == "today" || low == "now" {
        return Some(today_iso.to_string());
    }
    if low == "yesterday" {
        return shift_iso_days(today_iso, -1);
    }

    // ISO-order `YYYY/M/D`, `YYYY.M.D`, or unpadded `YYYY-M-D`
    for sep in ['-', '/', '.'] {
        let parts: Vec<&str> = s.split(sep).collect();
        if parts.len() == 3
            && parts[0].len() == 4
            && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        {
            if let (Ok(y), Ok(m), Ok(d)) = (
                parts[0].parse::<i32>(),
                parts[1].parse::<u32>(),
                parts[2].parse::<u32>(),
            ) {
                return format_checked_ymd(y, m, d);
            }
        }
    }

    // Unambiguous month-name dates (`Dec 14`, `Dec 14, 2026`, `14 Dec`, `14 Dec 2026`)
    let toks: Vec<&str> = s.split_whitespace().collect();
    if toks.len() == 2 || toks.len() == 3 {
        let year_opt: Option<i32> = if toks.len() == 3 {
            let y_tok = toks[2].trim_end_matches(',');
            if y_tok.len() == 4 && y_tok.bytes().all(|b| b.is_ascii_digit()) {
                y_tok.parse().ok()
            } else {
                None
            }
        } else {
            Some(ty)
        };
        if let Some(y) = year_opt {
            if let (Some(m), Some(d)) = (parse_month_name(toks[0]), parse_day_token(toks[1])) {
                return format_checked_ymd(y, m, d);
            }
            if let (Some(d), Some(m)) = (
                parse_day_token(toks[0]),
                parse_month_name(toks[1].trim_end_matches(',')),
            ) {
                return format_checked_ymd(y, m, d);
            }
        }
    }

    None
}

/// Normalizes natural date values inside a trailing `[...]` metadata bracket
/// (`[date yesterday]`, `[date Dec 14, 2026]`, `[verified human:dylan today]`).
fn normalize_bracket_natural_dates(bracket: &str, today_iso: &str) -> (String, bool) {
    let trimmed = bracket.trim();
    if !(trimmed.starts_with('[') && trimmed.ends_with(']')) {
        return (bracket.to_string(), false);
    }
    let inner = &trimmed[1..trimmed.len() - 1];
    let raw_segs: Vec<&str> = split_meta_csv(inner);
    let mut out_segs: Vec<String> = Vec::with_capacity(raw_segs.len());
    let mut changed = false;
    let mut i = 0;
    while i < raw_segs.len() {
        let seg = raw_segs[i];
        if seg.is_empty() {
            i += 1;
            continue;
        }
        let seg_low = seg.to_ascii_lowercase();
        if let Some(after_date) = seg_low.strip_prefix("date ") {
            let candidate = seg[seg.len() - after_date.len()..].trim();
            // Handle comma inside month-name year: `[date Dec 14, 2026]`
            let mut consumed_next = false;
            if i + 1 < raw_segs.len()
                && raw_segs[i + 1].len() == 4
                && raw_segs[i + 1].bytes().all(|b| b.is_ascii_digit())
            {
                let with_year = format!("{candidate}, {}", raw_segs[i + 1]);
                if let Some(iso) = resolve_natural_date(&with_year, today_iso) {
                    out_segs.push(format!("date {iso}"));
                    changed = true;
                    consumed_next = true;
                    i += 2;
                }
            }
            if !consumed_next {
                if let Some(iso) = resolve_natural_date(candidate, today_iso) {
                    if iso != candidate {
                        changed = true;
                    }
                    out_segs.push(format!("date {iso}"));
                } else {
                    out_segs.push(seg.to_string());
                }
                i += 1;
            }
            continue;
        }
        if seg_low.starts_with("verified ") {
            if let Some((actor_dec, val_raw)) = parse_actor_wire_prefix(&seg[9..]) {
                let val = val_raw.trim();
                if !val.is_empty() {
                    let wire_actor = format_actor(&actor_dec);
                    let mut consumed_next = false;
                    if i + 1 < raw_segs.len()
                        && raw_segs[i + 1].len() == 4
                        && raw_segs[i + 1].bytes().all(|b| b.is_ascii_digit())
                    {
                        let with_year = format!("{val}, {}", raw_segs[i + 1]);
                        if let Some(iso) = resolve_natural_date(&with_year, today_iso) {
                            out_segs.push(format!("verified {wire_actor} {iso}"));
                            changed = true;
                            consumed_next = true;
                            i += 2;
                        }
                    }
                    if !consumed_next {
                        if let Some(iso) = resolve_natural_date(val, today_iso) {
                            if iso != val {
                                changed = true;
                            }
                            out_segs.push(format!("verified {wire_actor} {iso}"));
                        } else {
                            out_segs.push(seg.to_string());
                        }
                        i += 1;
                    }
                    continue;
                }
            }
        }
        out_segs.push(seg.to_string());
        i += 1;
    }
    if !changed {
        return (bracket.to_string(), false);
    }
    (format!("[{}]", out_segs.join(", ")), true)
}

/// Auto-stamps `[date YYYY-MM-DD]` onto a single newly completed `.leaf` statement line
/// (`mark`, `xref`, `note`, or `note:`) if it does not already carry a date, and auto-converts
/// unambiguous natural dates (`today`, `yesterday`, `Dec 14`, `2026/12/18`) inside explicit date slots.
/// Designed to run once when a user finishes a line with Enter/newline; never alters
/// hand-stamped ISO dates, incomplete lines, comments, note prose, or `rule`/`chain` blocks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DraftFencePos {
    Outside,
    /// Opening `:::` fence line (eligible for creation `[date YYYY-MM-DD]` stamping).
    Opening,
    /// Body or closing line of a draft fence (never auto-stamped or mutated).
    InsideOrClosing(usize),
}

/// Classifies 0-based `target_idx` relative to fenced draft blocks (`::: ... :::`),
/// respecting indented `note:` bodies so literal `:::` inside notes is ignored.
fn draft_fence_position(lines: &[String], target_idx: usize) -> DraftFencePos {
    let mut draft_fence: Option<(usize, usize, usize)> = None;
    let mut in_note_scan = false;
    let mut note_indent_scan = 0usize;
    for (li, ln) in lines.iter().enumerate().take(target_idx + 1) {
        if let Some((open_idx, open_indent, min_colons)) = draft_fence {
            if li == target_idx {
                return DraftFencePos::InsideOrClosing(open_idx);
            }
            if crate::parser::is_draft_fence_close_with(ln, open_indent, min_colons) {
                draft_fence = None;
            }
            continue;
        }
        let ind = crate::parser::leading_indent_cols(ln);
        let tr = ln.trim();
        if in_note_scan {
            if !tr.is_empty() && ind <= note_indent_scan {
                in_note_scan = false;
            } else {
                continue;
            }
        }
        if let Some((open_indent, colons, _)) = crate::parser::draft_fence_open(ln) {
            if li == target_idx {
                return DraftFencePos::Opening;
            }
            draft_fence = Some((li, open_indent, colons));
            continue;
        }
        if ind > 0
            && (tr.eq_ignore_ascii_case("note:")
                || tr.to_ascii_lowercase().starts_with("note: ")
                || tr.to_ascii_lowercase().starts_with("note :"))
        {
            in_note_scan = true;
            note_indent_scan = ind;
        }
    }
    DraftFencePos::Outside
}

pub fn stamp_statement_line_date(source: &str, line_num: usize, date: &str) -> String {
    let clean_date = date.trim();
    if line_num == 0 || !is_valid_iso_date(clean_date) {
        return source.to_string();
    }
    let mut lines = split_lines_owned(source);
    let idx = line_num.saturating_sub(1);
    if idx >= lines.len() {
        return source.to_string();
    }

    match draft_fence_position(&lines, idx) {
        DraftFencePos::InsideOrClosing(_) => return source.to_string(),
        DraftFencePos::Opening => {
            let trimmed_end = lines[idx].trim_end_matches(|c| c == ' ' || c == '\t');
            let (body, bracket) = split_trailing_bracket(trimmed_end);
            if !bracket.is_empty() {
                let inner = bracket.trim_matches(|c| c == '[' || c == ']').trim();
                let has_date = inner.split(',').any(|p| {
                    let t = p.trim().to_ascii_lowercase();
                    t.starts_with("date ") || t.starts_with("verified ")
                });
                if has_date {
                    return source.to_string();
                }
                let merged = if inner.is_empty() {
                    format!("[date {clean_date}]")
                } else {
                    format!("[{inner}, date {clean_date}]")
                };
                lines[idx] = format!("{} {merged}", body.trim_end());
                return lines.join("\n");
            }
            lines[idx] = format!("{trimmed_end} [date {clean_date}]");
            return lines.join("\n");
        }
        DraftFencePos::Outside => {}
    }

    let raw_line = &lines[idx];
    let trimmed_end = raw_line.trim_end_matches(|c| c == ' ' || c == '\t');
    let indent_len = trimmed_end
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    let indent = &trimmed_end[..indent_len];
    let trimmed = &trimmed_end[indent_len..];
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return source.to_string();
    }

    // Header `date <val>` auto-converts unambiguous natural dates (`date today`, `date Dec 18`).
    if indent_len == 0
        && trimmed.len() > 5
        && trimmed.as_bytes()[..5].eq_ignore_ascii_case(b"date ")
    {
        let rest = trimmed[5..].trim();
        if let Some(iso) = resolve_natural_date(rest, clean_date) {
            if iso != rest {
                lines[idx] = format!("date {iso}");
                return lines.join("\n");
            }
        }
        return source.to_string();
    }

    // Parse full top-level `@...` lines as Bible references and auto-convert human/space-separated
    // forms (e.g. `@HAG 1 5`, `@rom 8 1-2`, `@1 Cor 13 4`) to canonical `@BOOK.CH.V` on Enter.
    if indent_len == 0 && trimmed.starts_with('@') {
        let after_at = &trimmed[1..];
        let (ref_raw, comment_suffix) = if let Some(hash_idx) = after_at.find(" #") {
            (after_at[..hash_idx].trim(), &after_at[hash_idx..])
        } else {
            (after_at.trim(), "")
        };
        let norm = ref_raw.replace(['\u{2013}', '\u{2014}'], "-");
        if let Some(parsed) = parse_ref(&norm) {
            if parsed.canonical != ref_raw {
                lines[idx] = format!("@{}{comment_suffix}", parsed.canonical);
                return lines.join("\n");
            }
        }
        return source.to_string();
    }
    if trimmed.starts_with('@') {
        return source.to_string();
    }

    let is_note_hdr = |s: &str| -> bool {
        s.eq_ignore_ascii_case("note:")
            || (s.len() >= 6
                && s.is_char_boundary(5)
                && s[..5].eq_ignore_ascii_case("note:")
                && s.as_bytes()[5].is_ascii_whitespace())
            || s.to_ascii_lowercase().starts_with("note :")
    };
    let is_bullet = |s: &str| -> bool {
        s.strip_prefix('-')
            .is_some_and(|r| (r.starts_with(' ') || r.starts_with('\t')) && !r.trim().is_empty())
    };

    // Must be inside an `@REF` block (never header, `rule`, `chain`, or inside an explicit `note:` body).
    let mut enclosing_at: Option<String> = None;
    let mut inside_explicit_note = false;
    let mut scan = idx;
    while scan > 0 {
        scan -= 1;
        let cur = &lines[scan];
        let cur_trimmed = cur.trim();
        if cur_trimmed.is_empty() || cur_trimmed.starts_with('#') {
            continue;
        }
        let cur_indent = cur.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
        if cur_indent < indent_len && is_note_hdr(cur_trimmed) {
            inside_explicit_note = true;
            break;
        }
        if cur_indent == 0 {
            if cur_trimmed.starts_with('@') {
                enclosing_at = Some(cur_trimmed.to_string());
                break;
            }
            if is_bullet(cur_trimmed) {
                continue;
            }
            break;
        }
    }
    if inside_explicit_note {
        return source.to_string();
    }
    let Some(at_header) = enclosing_at else {
        return source.to_string();
    };

    // Auto-convert bare `- ...` bullet lines inside an `@REF` block on Enter into canonical
    // `  note: [date YYYY-MM-DD]\n    - ...` (or indent into an immediately preceding `note:` bullet).
    if is_bullet(trimmed) {
        let prev_is_note_bullet = if idx > 0 {
            let prev = &lines[idx - 1];
            let prev_trimmed = prev.trim();
            let prev_indent = prev.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
            if prev_indent >= 4 && is_bullet(prev_trimmed) {
                let mut k = idx - 1;
                let mut found_note_hdr = false;
                while k > 0 {
                    k -= 1;
                    let c = &lines[k];
                    let ct = c.trim();
                    if ct.is_empty() {
                        break;
                    }
                    let ci = c.bytes().take_while(|b| *b == b' ' || *b == b'\t').count();
                    if ci < prev_indent {
                        found_note_hdr = is_note_hdr(ct);
                        break;
                    }
                }
                found_note_hdr
            } else {
                false
            }
        } else {
            false
        };
        if prev_is_note_bullet {
            lines[idx] = format!("    {trimmed}");
        } else {
            lines[idx] = format!("  note: [date {clean_date}]\n    {trimmed}");
        }
        return lines.join("\n");
    }

    // Handle `read <dates> [meta]` natural-date conversion (`read today`, `read yesterday`, `read Dec 14, 2026`).
    let (code_trimmed, inline_comment) = crate::parser::split_inline_comment(trimmed);
    let comment_suffix = match inline_comment {
        Some(c) => format!(" {c}"),
        None => String::new(),
    };
    let low_start = code_trimmed.to_ascii_lowercase();
    if low_start.starts_with("read ") {
        let (body, bracket) = split_trailing_bracket(code_trimmed);
        let after_read = body[5..].trim();
        let (dates_raw, tags_raw) = match after_read
            .as_bytes()
            .iter()
            .enumerate()
            .find(|&(i, &b)| b == b'#' && (i == 0 || after_read.as_bytes()[i - 1].is_ascii_whitespace()))
        {
            Some((i, _)) => (after_read[..i].trim(), after_read[i..].trim()),
            None => (after_read, ""),
        };
        let (norm_bracket, br_changed) = normalize_bracket_natural_dates(&bracket, clean_date);
        let mut dates_changed = false;
        let next_dates: Option<String> = if dates_raw.is_empty() {
            None
        } else if let Some(single_iso) = resolve_natural_date(dates_raw, clean_date) {
            if single_iso != dates_raw {
                dates_changed = true;
            }
            Some(single_iso)
        } else {
            let raw_parts: Vec<&str> = dates_raw.split(',').map(str::trim).collect();
            let mut resolved: Vec<String> = Vec::with_capacity(raw_parts.len());
            let mut ok = !raw_parts.is_empty();
            let mut i = 0;
            while i < raw_parts.len() {
                let p = raw_parts[i];
                if p.is_empty() {
                    ok = false;
                    break;
                }
                if i + 1 < raw_parts.len()
                    && raw_parts[i + 1].len() == 4
                    && raw_parts[i + 1].bytes().all(|b| b.is_ascii_digit())
                {
                    let with_year = format!("{p}, {}", raw_parts[i + 1]);
                    if let Some(iso) = resolve_natural_date(&with_year, clean_date) {
                        dates_changed = true;
                        resolved.push(iso);
                        i += 2;
                        continue;
                    }
                }
                if let Some(iso) = resolve_natural_date(p, clean_date) {
                    if iso != p {
                        dates_changed = true;
                    }
                    resolved.push(iso);
                    i += 1;
                } else {
                    ok = false;
                    break;
                }
            }
            if ok { Some(resolved.join(", ")) } else { None }
        };
        if let Some(canon_dates) = next_dates {
            if dates_changed || br_changed {
                let tag_suffix = if tags_raw.is_empty() {
                    String::new()
                } else {
                    format!(" {tags_raw}")
                };
                let rebuilt = if norm_bracket.is_empty() {
                    format!("{indent}read {canon_dates}{tag_suffix}{comment_suffix}")
                } else {
                    format!("{indent}read {canon_dates}{tag_suffix} {norm_bracket}{comment_suffix}")
                };
                lines[idx] = rebuilt;
                return lines.join("\n");
            }
        }
        return source.to_string();
    }

    // Normalize any natural dates inside trailing `[date ...]` / `[verified ...]` before validating.
    let (body_pre, bracket_pre) = split_trailing_bracket(code_trimmed);
    let (norm_bracket_pre, bracket_date_changed) = normalize_bracket_natural_dates(&bracket_pre, clean_date);
    let effective_trimmed = if bracket_date_changed {
        format!("{body_pre} {norm_bracket_pre}")
    } else {
        code_trimmed.to_string()
    };

    let is_multiline_note_header = is_note_hdr(&effective_trimmed);
    let is_stampable_stmt = is_multiline_note_header
        || low_start.starts_with("mark ")
        || low_start.starts_with("hl ")
        || low_start.starts_with("highlight ")
        || low_start.starts_with("xref ")
        || low_start.starts_with("link ")
        || low_start.starts_with("cf ")
        || low_start.starts_with("note ")
        || code_trimmed.starts_with("->")
        || code_trimmed.starts_with("<->")
        || code_trimmed.starts_with("=>")
        || code_trimmed.starts_with("<=>")
        || code_trimmed.starts_with('→')
        || code_trimmed.starts_with('↔');
    if !is_stampable_stmt {
        return source.to_string();
    }

    // Validate the statement with the real parser so incomplete lines, unclosed quotes,
    // or already-dated lines are handled with 100% accuracy.
    let probe = if is_multiline_note_header {
        format!("by human:reader\n\n{at_header}\n  {effective_trimmed}\n    _\n")
    } else {
        format!("by human:reader\n\n{at_header}\n  {effective_trimmed}\n")
    };
    let parsed = parse_document(&probe);
    if parsed.diagnostics.iter().any(|d| d.severity == "error") || parsed.artifacts.len() != 1 {
        return source.to_string();
    }
    let blame = match &parsed.artifacts[0] {
        Artifact::Mark { blame, .. }
        | Artifact::Xref { blame, .. }
        | Artifact::Note { blame, .. } => blame,
        Artifact::Read { .. } => return source.to_string(),
    };
    if blame.date.is_some() || blame.verified_date.is_some() {
        if bracket_date_changed {
            lines[idx] = format!("{indent}{effective_trimmed}{comment_suffix}");
            return lines.join("\n");
        }
        return source.to_string();
    }
    if source_header_date(source) == Some(clean_date) {
        return source.to_string();
    }

    let (body, bracket) = split_trailing_bracket(&effective_trimmed);
    let stamped = if bracket.is_empty() {
        format!("{indent}{body} [date {clean_date}]{comment_suffix}")
    } else {
        let inner = bracket
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .trim();
        if inner.is_empty() {
            format!("{indent}{body} [date {clean_date}]{comment_suffix}")
        } else {
            format!("{indent}{body} [{inner}, date {clean_date}]{comment_suffix}")
        }
    };
    lines[idx] = stamped;
    lines.join("\n")
}

/// True 2-way highlight toggle/replace:
/// - Same style on an existing whole-verse human mark -> removes it.
/// - Different style -> replaces style in place (preserving any existing date/tags).
/// - Otherwise -> inserts `  mark <style>` (with optional `[date YYYY-MM-DD]`).
pub fn apply_gui_mark(source: &str, ref_str: &str, style: &str, actor: &str) -> String {
    apply_gui_mark_dated(source, ref_str, style, actor, None)
}

pub fn apply_gui_mark_dated(
    source: &str,
    ref_str: &str,
    style: &str,
    actor: &str,
    date: Option<&str>,
) -> String {
    let actor_decoded = decode_actor_wire_full(actor.trim());
    let actor = actor_decoded.as_ref();
    let doc = parse_document(source);
    for a in &doc.artifacts {
        if let Artifact::Mark {
            line,
            ref_str: m_ref,
            style: m_style,
            quote: None,
            blame,
            ..
        } = a
        {
            if m_ref == ref_str
                && m_style != "none"
                && blame.actor_kind == ActorKind::Human
                && blame.by == actor
            {
                if m_style == style {
                    return delete_lines(source, *line, *line);
                }
                let mut lines = split_lines_owned(source);
                let idx = line.saturating_sub(1);
                if let Some(target_line) = lines.get_mut(idx) {
                    let indent_len = target_line
                        .bytes()
                        .take_while(|b| *b == b' ' || *b == b'\t')
                        .count();
                    let rest = &target_line[indent_len..];
                    if let Some(after_mark) = rest.strip_prefix("mark") {
                        let ws_len = after_mark
                            .bytes()
                            .take_while(|b| *b == b' ' || *b == b'\t')
                            .count();
                        if ws_len > 0 {
                            let after_ws = &after_mark[ws_len..];
                            let tok_len = after_ws
                                .bytes()
                                .take_while(|b| !b.is_ascii_whitespace())
                                .count();
                            if tok_len > 0 {
                                let prefix = &target_line[..indent_len + 4 + ws_len];
                                let suffix = &after_ws[tok_len..];
                                *target_line = format!("{prefix}{style}{suffix}");
                                return lines.join("\n");
                            }
                        }
                    }
                }
            }
        }
    }
    let mut meta_parts = Vec::new();
    if doc.header.by.as_deref() != Some(actor) {
        meta_parts.push(format!("by {}", format_actor(actor)));
    }
    if let Some(d) = date.map(str::trim).filter(|d| is_valid_iso_date(d)) {
        meta_parts.push(format!("date {d}"));
    }
    let meta = if meta_parts.is_empty() {
        String::new()
    } else {
        format!(" [{}]", meta_parts.join(", "))
    };
    insert_into_ref_block(source, ref_str, &format!("  mark {style}{meta}"))
}

fn is_valid_tr_code(tr: &str) -> bool {
    let bytes = tr.as_bytes();
    if bytes.len() < 2 || bytes.len() > 12 {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
}

pub fn apply_gui_phrase_mark_dated(
    source: &str,
    ref_str: &str,
    style: &str,
    phrase: &str,
    actor: &str,
    tr: Option<&str>,
    date: Option<&str>,
) -> String {
    let clean_phrase = phrase
        .trim()
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace(['\r', '\n'], " ");
    if clean_phrase.is_empty() {
        return apply_gui_mark_dated(source, ref_str, style, actor, date);
    }
    let actor_decoded = decode_actor_wire_full(actor.trim());
    let actor = actor_decoded.as_ref();
    let doc = parse_document(source);
    let mut meta_parts = Vec::new();
    if doc.header.by.as_deref() != Some(actor) {
        meta_parts.push(format!("by {}", format_actor(actor)));
    }
    if let Some(t) = tr {
        let t_clean = t.trim();
        if is_valid_tr_code(t_clean) {
            meta_parts.push(format!("tr {}", t_clean.to_ascii_uppercase()));
        }
    }
    if let Some(d) = date.map(str::trim).filter(|d| is_valid_iso_date(d)) {
        meta_parts.push(format!("date {d}"));
    }
    let meta = if meta_parts.is_empty() {
        String::new()
    } else {
        format!(" [{}]", meta_parts.join(", "))
    };
    insert_into_ref_block(
        source,
        ref_str,
        &format!("  mark {style} \"{clean_phrase}\"{meta}"),
    )
}

fn split_inline_tags_and_bracket(raw: &str) -> (String, Vec<String>, String) {
    let mut text = raw.trim().to_string();
    let mut bracket = String::new();

    if text.ends_with(']') {
        let (body, br) = split_trailing_bracket(&text);
        if !br.is_empty() {
            text = body;
            bracket = br;
        }
    } else if let Some(open_idx) = text.rfind('[') {
        let tail = &text[open_idx + 1..];
        let low = tail.trim_start().to_ascii_lowercase();
        if !tail.contains(']')
            && (low.starts_with("by ")
                || low.starts_with("rel ")
                || low.starts_with("verified ")
                || low.starts_with("plan ")
                || low.starts_with("date ")
                || low.starts_with("tr "))
        {
            bracket = format!("[{}]", tail.trim_end());
            text = text[..open_idx].trim_end().to_string();
        }
    }

    let mut tags: Vec<String> = Vec::new();
    let mut core_lines: Vec<String> = Vec::new();
    for line in text.replace("\r\n", "\n").split('\n') {
        let mut kept: Vec<&str> = Vec::new();
        let mut in_quote = false;
        let mut escaped = false;
        let bytes = line.as_bytes();
        let mut i = 0;
        let mut seg_start = 0;
        while i < bytes.len() {
            let b = bytes[i];
            if in_quote {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_quote = false;
                }
                i += 1;
                continue;
            }
            if b == b'"' {
                in_quote = true;
                i += 1;
                continue;
            }
            if b == b'#' && (i == 0 || bytes[i - 1] == b' ' || bytes[i - 1] == b'\t') {
                let mut end = i + 1;
                while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
                    end += 1;
                }
                let tok = &line[i..end];
                if let Some(norm) = normalize_tag(tok) {
                    if i > seg_start {
                        let pre = line[seg_start..i].trim_end_matches([' ', '\t']);
                        if !pre.is_empty() {
                            kept.push(pre);
                        }
                    }
                    if !tags.iter().any(|t| t.eq_ignore_ascii_case(&norm)) {
                        tags.push(norm);
                    }
                    let mut next = end;
                    while next < bytes.len() && (bytes[next] == b' ' || bytes[next] == b'\t') {
                        next += 1;
                    }
                    seg_start = next;
                    i = next;
                    continue;
                }
            }
            i += 1;
        }
        if seg_start < line.len() {
            let rem = line[seg_start..].trim_end_matches([' ', '\t']);
            if !rem.is_empty() {
                kept.push(rem);
            }
        }
        core_lines.push(kept.join(" "));
    }
    let core = core_lines.join("\n").trim_matches('\n').to_string();
    (core, tags, bracket)
}

fn parse_inline_refs_list(raw: &str) -> Option<Vec<String>> {
    let parts: Vec<&str> = raw
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(parts.len());
    for p in parts {
        let parsed = parse_ref(p)?;
        out.push(parsed.canonical);
    }
    Some(out)
}

fn strip_inline_arrow(s: &str) -> Option<(&'static str, &str)> {
    for (prefix, canon) in [
        ("<->", "<->"),
        ("<=>", "<->"),
        ("↔", "<->"),
        ("-->", "->"),
        ("->", "->"),
        ("=>", "->"),
        ("→", "->"),
    ] {
        if let Some(rest) = s.strip_prefix(prefix) {
            if rest.starts_with(char::is_whitespace) {
                return Some((canon, rest.trim_start()));
            }
        }
    }
    None
}

fn extract_bracket_plan(bracket: &str) -> Option<String> {
    let inner = bracket.trim().strip_prefix('[')?.strip_suffix(']')?.trim();
    for seg in split_meta_csv(inner) {
        let trimmed = seg.trim();
        if trimmed.len() > 5 && trimmed.as_bytes()[..5].eq_ignore_ascii_case(b"plan ") {
            let val = trimmed[5..].trim();
            let unquoted = val
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .unwrap_or(val)
                .trim();
            if !unquoted.is_empty() {
                return Some(unquoted.to_string());
            }
        }
    }
    None
}

fn finalize_inline_header_line(
    first: &str,
    ref_str: &str,
    actor_wire: &str,
    need_by: bool,
    today_iso: &str,
    header_date: Option<&str>,
    is_multiline: bool,
) -> String {
    let mut line = first.to_string();
    let (body, bracket) = split_trailing_bracket(&line);
    if need_by && !bracket_has_explicit_by(&bracket) {
        line = if bracket.is_empty() {
            format!("{body} [by {actor_wire}]")
        } else {
            let inner = bracket[1..bracket.len() - 1].trim();
            if inner.is_empty() {
                format!("{body} [by {actor_wire}]")
            } else {
                format!("{body} [{inner}, by {actor_wire}]")
            }
        };
    }
    let clean_today = today_iso.trim();
    if is_valid_iso_date(clean_today) {
        let mut probe = format!("by {actor_wire}\n");
        let stmt_line_num = if let Some(hd) = header_date.filter(|d| is_valid_iso_date(d)) {
            probe.push_str(&format!("date {hd}\n"));
            5
        } else {
            4
        };
        probe.push_str(&format!("\n@{ref_str}\n  {line}"));
        if is_multiline {
            probe.push_str("\n    _");
        }
        probe.push('\n');
        let stamped = stamp_statement_line_date(&probe, stmt_line_num, clean_today);
        if let Some(s_line) = stamped.lines().nth(stmt_line_num - 1) {
            return s_line.to_string();
        }
    }
    format!("  {line}")
}

/// Single-source inline passage composer mutation shared identically across Web (WASM) and iOS (C-FFI).
/// Accepts plain margin notes or structured shorthand (`mark`, `xref`/`->`/`<->`, `read`, `chain`, `note`)
/// with optional leading `/` command prefix, decodes wire-quoted actors cleanly so matching `header.by`
/// never emits redundant `[by ...]`, and stamps local `today_iso`.
pub fn apply_inline_input(
    source: &str,
    ref_str: &str,
    raw_input: &str,
    actor: &str,
    today_iso: &str,
) -> String {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() || ref_str.trim().is_empty() {
        return source.to_string();
    }

    let effective_raw = if let Some(after_slash) = trimmed.strip_prefix('/') {
        let cmd = after_slash.trim_start();
        let low = cmd.to_ascii_lowercase();
        let is_known_slash = low == "read"
            || low.starts_with("read ")
            || low.starts_with("mark ")
            || low.starts_with("xref ")
            || low.starts_with("chain ")
            || low.starts_with("note ")
            || cmd.starts_with("->")
            || cmd.starts_with("<->");
        if is_known_slash {
            cmd
        } else {
            return source.to_string();
        }
    } else {
        trimmed
    };

    let actor_decoded = decode_actor_wire_full(actor.trim());
    let actor_clean = if actor_decoded.is_empty() {
        "human:reader"
    } else {
        actor_decoded.as_ref()
    };
    let actor_wire = format_actor(actor_clean);
    let doc = parse_document(source);
    let need_by = doc.header.by.as_deref() != Some(actor_clean);
    let header_date = doc.header.date.as_deref();
    let low = effective_raw.to_ascii_lowercase();

    // 1. `chain <name>`
    if low.starts_with("chain ") {
        let name = effective_raw[6..].trim().trim_matches('"').trim();
        if !name.is_empty() {
            return append_ref_to_chain(source, name, ref_str, actor_clean);
        }
    }

    // 2. Arrow-led xref (`-> Rom 5:1`, `<-> GAL.4.6`, `→ ROM.5.1`, `↔ GAL.4.6`)
    if let Some((arrow, rest)) = strip_inline_arrow(effective_raw) {
        let (core, _tags, bracket) = split_inline_tags_and_bracket(rest);
        if let Some(refs) = parse_inline_refs_list(&core) {
            let br_str = if bracket.is_empty() {
                String::new()
            } else {
                format!(" {bracket}")
            };
            let first = format!("xref {arrow} {}{br_str}", refs.join(", "));
            let stmt = finalize_inline_header_line(
                &first,
                ref_str,
                &actor_wire,
                need_by,
                today_iso,
                header_date,
                false,
            );
            return insert_into_ref_block(source, ref_str, &stmt);
        }
    }

    // 3. Explicit `xref ...`
    if low.starts_with("xref ") {
        let (core, _tags, bracket) = split_inline_tags_and_bracket(&effective_raw[5..]);
        let (arrow, ref_part) = strip_inline_arrow(core.trim()).unwrap_or(("->", core.trim()));
        if let Some(refs) = parse_inline_refs_list(ref_part) {
            let br_str = if bracket.is_empty() {
                String::new()
            } else {
                format!(" {bracket}")
            };
            let first = format!("xref {arrow} {}{br_str}", refs.join(", "));
            let stmt = finalize_inline_header_line(
                &first,
                ref_str,
                &actor_wire,
                need_by,
                today_iso,
                header_date,
                false,
            );
            return insert_into_ref_block(source, ref_str, &stmt);
        }
    }

    // 4. `mark ...` (styleless `#tag`, style/color alias, or quoted phrase)
    if low.starts_with("mark ") {
        let (core, tags, bracket) = split_inline_tags_and_bracket(&effective_raw[5..]);
        let tag_str = if tags.is_empty() {
            String::new()
        } else {
            format!(" {}", tags.join(" "))
        };
        let br_str = if bracket.is_empty() {
            String::new()
        } else {
            format!(" {bracket}")
        };

        // Styleless mark (`mark #tag...` or lenient `mark none #tag...`)
        if (core.is_empty() || core.eq_ignore_ascii_case("none")) && !tags.is_empty() {
            let first = format!("mark{tag_str}{br_str}");
            let stmt = finalize_inline_header_line(
                &first,
                ref_str,
                &actor_wire,
                need_by,
                today_iso,
                header_date,
                false,
            );
            return insert_into_ref_block(source, ref_str, &stmt);
        }

        if let Some(after_q) = core.strip_prefix('"') {
            let phrase = after_q.strip_suffix('"').unwrap_or(after_q).trim();
            if !phrase.is_empty() {
                let first = format!(
                    "mark gold \"{}\"{tag_str}{br_str}",
                    escape_leaf_quoted(phrase)
                );
                let stmt = finalize_inline_header_line(
                    &first,
                    ref_str,
                    &actor_wire,
                    need_by,
                    today_iso,
                    header_date,
                    false,
                );
                return insert_into_ref_block(source, ref_str, &stmt);
            }
        } else {
            let mut split = core.splitn(2, char::is_whitespace);
            let first_tok = split.next().unwrap_or("");
            let rest = split.next().unwrap_or("").trim();
            if let Some(style) = canonical_mark_style(first_tok) {
                let phrase_part = if rest.is_empty() {
                    String::new()
                } else if let Some(after_q) = rest.strip_prefix('"') {
                    let inner = after_q.strip_suffix('"').unwrap_or(after_q).trim();
                    if inner.is_empty() {
                        String::new()
                    } else {
                        format!(" \"{}\"", escape_leaf_quoted(inner))
                    }
                } else {
                    format!(" \"{}\"", escape_leaf_quoted(rest))
                };
                let first = format!("mark {style}{phrase_part}{tag_str}{br_str}");
                let stmt = finalize_inline_header_line(
                    &first,
                    ref_str,
                    &actor_wire,
                    need_by,
                    today_iso,
                    header_date,
                    false,
                );
                return insert_into_ref_block(source, ref_str, &stmt);
            }
        }
    }

    // 5. `read [dates] [#tag...] [meta]`
    if low == "read" {
        let dt = if is_valid_iso_date(today_iso.trim()) {
            today_iso.trim()
        } else {
            "2026-12-15"
        };
        return apply_gui_read(source, ref_str, dt, None, actor_clean);
    }
    if low.starts_with("read ") {
        let (core, tags, bracket) = split_inline_tags_and_bracket(&effective_raw[5..]);
        let raw_parts: Vec<&str> = core
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        let mut resolved: Vec<String> = Vec::new();
        let mut all_valid = !raw_parts.is_empty();
        if raw_parts.is_empty() && !tags.is_empty() {
            let dt = if is_valid_iso_date(today_iso.trim()) {
                today_iso.trim()
            } else {
                "2026-12-15"
            };
            resolved.push(dt.to_string());
            all_valid = true;
        } else {
            for p in &raw_parts {
                if let Some(iso) = resolve_natural_date(p, today_iso) {
                    resolved.push(iso);
                } else {
                    all_valid = false;
                    break;
                }
            }
        }
        if all_valid {
            let has_by = bracket_has_explicit_by(&bracket);
            if resolved.len() == 1 && tags.is_empty() && !has_by {
                let plan = extract_bracket_plan(&bracket);
                return apply_gui_read(source, ref_str, &resolved[0], plan.as_deref(), actor_clean);
            }
            let tag_str = if tags.is_empty() {
                String::new()
            } else {
                format!(" {}", tags.join(" "))
            };
            let br_str = if bracket.is_empty() {
                String::new()
            } else {
                format!(" {bracket}")
            };
            let first = format!("read {}{tag_str}{br_str}", resolved.join(", "));
            let stmt = finalize_inline_header_line(
                &first,
                ref_str,
                &actor_wire,
                need_by,
                "",
                None,
                false,
            );
            return insert_into_ref_block(source, ref_str, &stmt);
        }
    }

    // 6. Bare `#tag...` (no prose) -> styleless passage mark (`mark #tag...`)
    if !low.starts_with("note ") {
        let (core, tags, bracket) = split_inline_tags_and_bracket(effective_raw);
        if core.trim().is_empty() && !tags.is_empty() {
            let br_str = if bracket.is_empty() {
                String::new()
            } else {
                format!(" {bracket}")
            };
            let first = format!("mark {}{br_str}", tags.join(" "));
            let stmt = finalize_inline_header_line(
                &first,
                ref_str,
                &actor_wire,
                need_by,
                today_iso,
                header_date,
                false,
            );
            return insert_into_ref_block(source, ref_str, &stmt);
        }
    }

    // 6. Explicit `note ...` or default plain prose note
    let (body_text, tags, bracket) = if low.starts_with("note ") {
        let (core, tags, bracket) = split_inline_tags_and_bracket(&effective_raw[5..]);
        if let Some(after_q) = core.strip_prefix('"') {
            let inner = after_q.strip_suffix('"').unwrap_or(after_q).trim();
            (
                if inner.is_empty() { core } else { inner.to_string() },
                tags,
                bracket,
            )
        } else if !core.is_empty() {
            let first_word = core
                .split_whitespace()
                .next()
                .unwrap_or("")
                .to_ascii_lowercase();
            let looks_like_sentence = matches!(
                first_word.as_str(),
                "how" | "that" | "the" | "this" | "these" | "why" | "when" | "what" | "here" | "also"
            );
            if looks_like_sentence {
                let (full_core, full_tags, full_br) = split_inline_tags_and_bracket(effective_raw);
                (full_core, full_tags, full_br)
            } else {
                (core, tags, bracket)
            }
        } else {
            let (full_core, full_tags, full_br) = split_inline_tags_and_bracket(effective_raw);
            (full_core, full_tags, full_br)
        }
    } else {
        split_inline_tags_and_bracket(effective_raw)
    };

    let final_body = if body_text.trim().is_empty() {
        effective_raw.to_string()
    } else {
        body_text
    };
    let tag_str = if tags.is_empty() {
        String::new()
    } else {
        format!(" {}", tags.join(" "))
    };
    let br_str = if bracket.is_empty() {
        String::new()
    } else {
        format!(" {bracket}")
    };
    let hdr_first = format!("note:{tag_str}{br_str}");
    let stamped_hdr = finalize_inline_header_line(
        &hdr_first,
        ref_str,
        &actor_wire,
        need_by,
        today_iso,
        header_date,
        true,
    );
    let mut out_lines = vec![stamped_hdr];
    for l in final_body.replace("\r\n", "\n").split('\n') {
        let t = l.trim();
        if t.is_empty() {
            out_lines.push(String::new());
        } else {
            out_lines.push(format!("    {t}"));
        }
    }
    insert_into_ref_block(source, ref_str, &out_lines.join("\n"))
}

pub fn apply_gui_xref(
    source: &str,
    anchor_ref: &str,
    target_ref: &str,
    actor: &str,
    bidirectional: bool,
    rel: Option<&str>,
) -> String {
    apply_gui_xref_dated(source, anchor_ref, target_ref, actor, bidirectional, rel, None)
}

pub fn apply_gui_xref_dated(
    source: &str,
    anchor_ref: &str,
    target_ref: &str,
    actor: &str,
    bidirectional: bool,
    rel: Option<&str>,
    date: Option<&str>,
) -> String {
    let actor_decoded = decode_actor_wire_full(actor.trim());
    let actor = actor_decoded.as_ref();
    let doc = parse_document(source);
    let mut has_out = false;
    let mut has_in = false;
    let mut upgrade_line: Option<usize> = None;
    for a in &doc.artifacts {
        if let Artifact::Xref {
            line,
            from,
            to,
            bidirectional: bidir,
            from_chain,
            ..
        } = a
        {
            if from == anchor_ref && to == target_ref {
                has_out = true;
                if *bidir {
                    has_in = true;
                } else if !*from_chain && upgrade_line.is_none() {
                    upgrade_line = Some(*line);
                }
            } else if from == target_ref && to == anchor_ref {
                has_in = true;
                if *bidir {
                    has_out = true;
                } else if !*from_chain && upgrade_line.is_none() {
                    upgrade_line = Some(*line);
                }
            }
        }
    }
    if bidirectional {
        if has_out && has_in {
            return source.to_string();
        }
        if let Some(target_line) = upgrade_line {
            let line_xref_count = doc
                .artifacts
                .iter()
                .filter(|a| matches!(a, Artifact::Xref { line, from_chain: false, .. } if *line == target_line))
                .count();
            if line_xref_count == 1 {
                let mut lines: Vec<String> = source.split('\n').map(String::from).collect();
                if target_line >= 1 && target_line <= lines.len() {
                    let line_ref = &mut lines[target_line - 1];
                    let head_end = line_ref.find('[').unwrap_or(line_ref.len());
                    if let Some(arrow_pos) = line_ref[..head_end].find("->") {
                        let is_already_bidir = arrow_pos > 0
                            && line_ref.as_bytes()[arrow_pos - 1] == b'<';
                        if !is_already_bidir {
                            line_ref.replace_range(arrow_pos..arrow_pos + 2, "<->");
                            return lines.join("\n");
                        }
                    }
                }
            }
        }
    } else if has_out {
        return source.to_string();
    }
    let mut meta_parts = Vec::new();
    if let Some(r) = rel {
        let r_trim = r.trim();
        if !r_trim.is_empty() && r_trim != "see" {
            meta_parts.push(format!("rel {r_trim}"));
        }
    }
    if doc.header.by.as_deref() != Some(actor) {
        meta_parts.push(format!("by {}", format_actor(actor)));
    }
    if let Some(d) = date.map(str::trim).filter(|d| is_valid_iso_date(d)) {
        meta_parts.push(format!("date {d}"));
    }
    let meta = if meta_parts.is_empty() {
        String::new()
    } else {
        format!(" [{}]", meta_parts.join(", "))
    };
    let arrow = if bidirectional { "<->" } else { "->" };
    insert_into_ref_block(source, anchor_ref, &format!("  xref {arrow} {target_ref}{meta}"))
}

fn rewrite_single_xref_arrow(source: &str, target_line: usize, to_bidir: bool) -> Option<String> {
    let mut lines: Vec<String> = source.split('\n').map(String::from).collect();
    if target_line < 1 || target_line > lines.len() {
        return None;
    }
    let line_ref = &mut lines[target_line - 1];
    let head_end = line_ref.find('[').unwrap_or(line_ref.len());
    if to_bidir {
        if let Some(arrow_pos) = line_ref[..head_end].find("->") {
            let is_already_bidir = arrow_pos > 0 && line_ref.as_bytes()[arrow_pos - 1] == b'<';
            if !is_already_bidir {
                line_ref.replace_range(arrow_pos..arrow_pos + 2, "<->");
                return Some(lines.join("\n"));
            }
        }
    } else if let Some(arrow_pos) = line_ref[..head_end].find("<->") {
        line_ref.replace_range(arrow_pos..arrow_pos + 3, "->");
        return Some(lines.join("\n"));
    }
    None
}

fn extract_trailing_bracket_meta(source: &str, target_line: usize) -> String {
    let Some(raw) = source.split('\n').nth(target_line.saturating_sub(1)) else {
        return String::new();
    };
    let (_, _, bracket, comment_suffix) = split_statement_parts(raw);
    let mut out = String::new();
    if !bracket.is_empty() {
        out.push(' ');
        out.push_str(&bracket);
    }
    if !comment_suffix.is_empty() {
        out.push_str(&comment_suffix);
    }
    out
}

pub fn set_gui_xref_direction(
    source: &str,
    anchor_ref: &str,
    target_ref: &str,
    direction: &str,
    actor: &str,
    rel: Option<&str>,
    date: Option<&str>,
) -> String {
    let dir = direction.trim().to_ascii_lowercase();
    if !matches!(dir.as_str(), "out" | "in" | "bidir") {
        return source.to_string();
    }
    let doc = parse_document(source);
    let mut has_out = false;
    let mut has_in = false;
    let mut matches_list: Vec<(usize, bool, bool)> = Vec::new(); // (line, is_fwd, is_bidir)
    for a in &doc.artifacts {
        if let Artifact::Xref {
            line,
            from,
            to,
            bidirectional: bidir,
            from_chain,
            ..
        } = a
        {
            if from == anchor_ref && to == target_ref {
                has_out = true;
                if *bidir {
                    has_in = true;
                }
                if !*from_chain {
                    matches_list.push((*line, true, *bidir));
                }
            } else if from == target_ref && to == anchor_ref {
                has_in = true;
                if *bidir {
                    has_out = true;
                }
                if !*from_chain {
                    matches_list.push((*line, false, *bidir));
                }
            }
        }
    }
    let already_exact = match dir.as_str() {
        "bidir" => has_out && has_in,
        "out" => has_out && !has_in,
        "in" => has_in && !has_out,
        _ => false,
    };
    if already_exact {
        return source.to_string();
    }

    let is_single_target_line = |target_line: usize| -> bool {
        doc.artifacts
            .iter()
            .filter(|a| matches!(a, Artifact::Xref { line, from_chain: false, .. } if *line == target_line))
            .count()
            == 1
    };

    match dir.as_str() {
        "bidir" => apply_gui_xref_dated(source, anchor_ref, target_ref, actor, true, rel, date),
        "out" | "in" => {
            let want_fwd = dir == "out";
            // Case 1: Single matching xref on a single-target line
            if matches_list.len() == 1 {
                let (line, is_fwd, is_bidir) = matches_list[0];
                if is_single_target_line(line) {
                    // Same anchor block: just downgrade `<->` -> `->` in-place
                    if is_bidir && is_fwd == want_fwd {
                        if let Some(updated) = rewrite_single_xref_arrow(source, line, false) {
                            return updated;
                        }
                    }
                    // Opposite anchor block (flip direction or downgrade `<->` onto the other side):
                    // preserve trailing `[meta]` when moving to the target block.
                    let preserved_meta = extract_trailing_bracket_meta(source, line);
                    let removed = delete_lines(source, line, line);
                    let (new_anchor, new_target) = if want_fwd {
                        (anchor_ref, target_ref)
                    } else {
                        (target_ref, anchor_ref)
                    };
                    return insert_into_ref_block(
                        &removed,
                        new_anchor,
                        &format!("  xref -> {new_target}{preserved_meta}"),
                    );
                }
            }
            // Case 2: Both separate one-way lines exist -> remove the unwanted direction(s)
            if has_out && has_in && matches_list.len() >= 2 {
                let mut cur = source.to_string();
                let mut to_remove: Vec<usize> = matches_list
                    .iter()
                    .filter(|&&(line, is_fwd, is_bidir)| {
                        !is_bidir && is_fwd != want_fwd && is_single_target_line(line)
                    })
                    .map(|&(line, _, _)| line)
                    .collect();
                to_remove.sort_unstable();
                to_remove.dedup();
                if !to_remove.is_empty() {
                    for line in to_remove.into_iter().rev() {
                        cur = delete_lines(&cur, line, line);
                    }
                    return cur;
                }
            }
            // Case 3: Unlinked or multi-target line -> insert clean one-way xref
            let (new_anchor, new_target) = if want_fwd {
                (anchor_ref, target_ref)
            } else {
                (target_ref, anchor_ref)
            };
            apply_gui_xref_dated(source, new_anchor, new_target, actor, false, rel, date)
        }
        _ => source.to_string(),
    }
}

#[derive(Debug, Clone, Default)]
pub struct SendArtifactRequest<'a> {
    pub kind: &'a str,
    pub ref_str: &'a str,
    pub text: Option<&'a str>,
    pub rule_name: Option<&'a str>,
    pub where_expr: Option<&'a str>,
    pub apply_tags: Vec<String>,
    pub to: Option<&'a str>,
    pub bidirectional: bool,
    pub rel: Option<&'a str>,
    pub style: Option<&'a str>,
    pub quote: Option<&'a str>,
    pub tr: Option<&'a str>,
    pub tags: Vec<String>,
    pub by: Option<&'a str>,
    pub via: Option<&'a str>,
    pub date: Option<&'a str>,
    pub verified_by: Option<&'a str>,
    pub verified_date: Option<&'a str>,
    pub extra_meta: Vec<String>,
    pub origin_file: Option<&'a str>,
}

#[derive(Debug, Clone)]
pub struct SendArtifactResult {
    pub source: String,
    pub added: bool,
}

impl SendArtifactResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.source.len() + 48);
        out.push_str("{\"source\":");
        push_json_escaped(&mut out, &self.source);
        out.push_str(",\"added\":");
        out.push_str(if self.added { "true" } else { "false" });
        out.push('}');
        out
    }
}

fn is_external_origin_file(origin_file: Option<&str>) -> Option<&str> {
    let f = origin_file?.trim();
    if f.is_empty() {
        return None;
    }
    let low = f.to_ascii_lowercase();
    if low == "study.leaf" || low == "primary.leaf" {
        return None;
    }
    Some(f)
}

/// Copies a single artifact (`note`, `xref`, `mark`, or top-level `rule`) into `target_source`
/// with full canonical provenance (`by`, `verified`, `date`, `rel`, `tr`, and merged `#tags`
/// including a canonical source tag from `origin_file` for passage artifacts), deduplicating
/// idempotently without disturbing existing comments or block order in `target_source`.
pub fn send_artifact_to_leaf(target_source: &str, req: &SendArtifactRequest<'_>) -> SendArtifactResult {
    let target_doc = parse_document(target_source);
    let target_header_by = target_doc.header.by.as_deref().unwrap_or("");
    let target_header_date = target_doc.header.date.as_deref();
    let external_origin = is_external_origin_file(req.origin_file);

    // Resolve authoritative `by` attribution: preserve original author/source, never silently
    // attributing an external commentary's artifact to the target file's personal human author
    // and never emitting non-authorable `rule:*` actors.
    let mut effective_by = decode_actor_wire_full(req.by.unwrap_or("").trim()).into_owned();
    if effective_by.to_ascii_lowercase().starts_with("rule:") {
        effective_by.clear();
    }
    if let Some(ext_file) = external_origin {
        if effective_by.is_empty() || effective_by == "human:reader" {
            if let Some(tag) = tag_from_filename(ext_file) {
                let slug = tag.trim_start_matches('#');
                if !slug.is_empty() {
                    effective_by = format!("source:{slug}");
                }
            }
        }
    }

    let emit_by = !effective_by.is_empty()
        && (effective_by != target_header_by
            || effective_by.starts_with("source:")
            || effective_by.starts_with("ai:")
            || effective_by.starts_with("tool:"));
    let valid_via = req.via.map(str::trim).filter(|s| !s.is_empty());
    let valid_date = req.date.map(str::trim).filter(|d| is_valid_iso_date(d));
    let valid_vby = req.verified_by.map(str::trim).filter(|s| !s.is_empty());
    let valid_vdate = req.verified_date.map(str::trim).filter(|d| is_valid_iso_date(d));
    let push_common_provenance = |parts: &mut Vec<String>| {
        if emit_by {
            parts.push(format!("by {}", format_actor(&effective_by)));
        }
        if let Some(via) = valid_via {
            parts.push(format!("via {}", format_actor(via)));
        }
        if let Some(vb) = valid_vby {
            let fvb = format_actor(vb);
            match valid_vdate {
                Some(vd) => parts.push(format!("verified {fvb} {vd}")),
                None => parts.push(format!("verified {fvb}")),
            }
        }
        if let Some(dt) = valid_date {
            if target_header_date != Some(dt) {
                parts.push(format!("date {dt}"));
            }
        }
        for ext in &req.extra_meta {
            let trimmed = ext.trim();
            if !trimmed.is_empty() && !parts.iter().any(|p| p == trimmed) {
                parts.push(trimmed.to_string());
            }
        }
    };

    if req.kind == "rule" {
        let clean_where = req.where_expr.or(req.text).unwrap_or("").trim();
        let clean_style = req.style.map(str::trim).filter(|s| !s.is_empty());
        let mut mark_tags: Vec<String> = Vec::new();
        let mut seen_mt: HashSet<String> = HashSet::new();
        for raw_tag in &req.tags {
            if let Some(t) = normalize_tag(raw_tag) {
                if seen_mt.insert(t.clone()) {
                    mark_tags.push(t);
                }
            }
        }
        mark_tags.sort();
        let mut apply_tags: Vec<String> = Vec::new();
        let mut seen_at: HashSet<String> = HashSet::new();
        for raw_tag in &req.apply_tags {
            if let Some(t) = normalize_tag(raw_tag) {
                if seen_at.insert(t.clone()) {
                    apply_tags.push(t);
                }
            }
        }
        apply_tags.sort();

        if clean_where.is_empty() || (clean_style.is_none() && apply_tags.is_empty()) {
            return SendArtifactResult {
                source: target_source.to_string(),
                added: false,
            };
        }
        let norm_where = normalize_ws_lower(clean_where);
        let dup = target_doc.rules.iter().any(|r| {
            let mut r_apply = r.apply_tags.clone();
            r_apply.sort();
            normalize_ws_lower(&r.where_expr) == norm_where
                && r.style.as_deref() == clean_style
                && r_apply == apply_tags
        });
        if dup {
            return SendArtifactResult {
                source: target_source.to_string(),
                added: false,
            };
        }

        let clean_name = req
            .rule_name
            .or(req.quote)
            .unwrap_or("")
            .trim()
            .replace('"', "'");
        let final_name = if clean_name.is_empty() {
            "Study Rule"
        } else {
            clean_name.as_str()
        };
        let mut meta_parts: Vec<String> = Vec::new();
        push_common_provenance(&mut meta_parts);
        let meta_str = if meta_parts.is_empty() {
            String::new()
        } else {
            format!(" [{}]", meta_parts.join(", "))
        };
        let mut block = format!("rule \"{final_name}\"{meta_str}\n  where {clean_where}");
        if let Some(st) = clean_style {
            let tag_str = if mark_tags.is_empty() {
                String::new()
            } else {
                format!(" {}", mark_tags.join(" "))
            };
            block.push_str(&format!("\n  mark {st}{tag_str}"));
        }
        if !apply_tags.is_empty() {
            block.push_str(&format!("\n  tag {}", apply_tags.join(" ")));
        }
        let trimmed = target_source.trim_end();
        let next_source = if trimmed.is_empty() {
            format!("{block}\n")
        } else {
            format!("{trimmed}\n\n{block}\n")
        };
        return SendArtifactResult {
            source: next_source,
            added: true,
        };
    }

    let canon_ref = parse_ref(req.ref_str)
        .map(|p| p.canonical)
        .unwrap_or_else(|| req.ref_str.trim().to_string());
    if canon_ref.is_empty() {
        return SendArtifactResult {
            source: target_source.to_string(),
            added: false,
        };
    }

    // Merge and canonicalize tags (original artifact tags + source tag from external origin file).
    let mut merged_tags: Vec<String> = Vec::new();
    let mut seen_tags: HashSet<String> = HashSet::new();
    for raw_tag in &req.tags {
        if let Some(t) = normalize_tag(raw_tag) {
            if seen_tags.insert(t.clone()) {
                merged_tags.push(t);
            }
        }
    }
    if let Some(ext_file) = external_origin {
        if let Some(src_tag) = tag_from_filename(ext_file) {
            if seen_tags.insert(src_tag.clone()) {
                merged_tags.push(src_tag);
            }
        }
    }
    merged_tags.sort();

    let mut meta_parts: Vec<String> = Vec::new();

    let stmt = match req.kind {
        "note" => {
            let clean_text = req.text.unwrap_or("").trim();
            if clean_text.is_empty() {
                return SendArtifactResult {
                    source: target_source.to_string(),
                    added: false,
                };
            }
            let norm_new = clean_text.replace("\r\n", "\n");
            let dup = target_doc.artifacts.iter().any(|a| {
                matches!(
                    a,
                    Artifact::Note { ref_str, text, blame, .. }
                        if ref_str == &canon_ref
                            && text.trim().replace("\r\n", "\n") == norm_new
                            && (effective_by.is_empty() || blame.by == effective_by)
                            && blame.via.as_deref() == valid_via
                )
            });
            if dup {
                return SendArtifactResult {
                    source: target_source.to_string(),
                    added: false,
                };
            }
            push_common_provenance(&mut meta_parts);
            let tag_str = if merged_tags.is_empty() {
                String::new()
            } else {
                format!(" {}", merged_tags.join(" "))
            };
            let meta_str = if meta_parts.is_empty() {
                String::new()
            } else {
                format!(" [{}]", meta_parts.join(", "))
            };
            let mut out = format!("  note:{tag_str}{meta_str}");
            for ln in norm_new.lines() {
                out.push('\n');
                if !ln.trim().is_empty() {
                    out.push_str("    ");
                    out.push_str(ln.trim_end());
                }
            }
            out
        }
        "xref" => {
            let raw_to = req.to.unwrap_or("").trim();
            let canon_to = parse_ref(raw_to)
                .map(|p| p.canonical)
                .unwrap_or_else(|| raw_to.to_string());
            if canon_to.is_empty() {
                return SendArtifactResult {
                    source: target_source.to_string(),
                    added: false,
                };
            }
            let dup = target_doc.artifacts.iter().any(|a| {
                matches!(
                    a,
                    Artifact::Xref { from, to, bidirectional, blame, .. }
                        if from == &canon_ref
                            && to == &canon_to
                            && *bidirectional == req.bidirectional
                            && (effective_by.is_empty() || blame.by == effective_by)
                            && blame.via.as_deref() == valid_via
                )
            });
            if dup {
                return SendArtifactResult {
                    source: target_source.to_string(),
                    added: false,
                };
            }
            if let Some(rel) = req.rel.map(str::trim).filter(|r| !r.is_empty() && *r != "see") {
                meta_parts.push(format!("rel {rel}"));
            }
            push_common_provenance(&mut meta_parts);
            let arrow = if req.bidirectional { "<->" } else { "->" };
            let meta_str = if meta_parts.is_empty() {
                String::new()
            } else {
                format!(" [{}]", meta_parts.join(", "))
            };
            format!("  xref {arrow} {canon_to}{meta_str}")
        }
        "mark" => {
            let style = req.style.unwrap_or("gold").trim();
            let clean_quote = req.quote.map(str::trim).filter(|q| !q.is_empty());
            let dup = target_doc.artifacts.iter().any(|a| {
                matches!(
                    a,
                    Artifact::Mark { ref_str, style: s, quote, blame, .. }
                        if ref_str == &canon_ref
                            && s == style
                            && quote.as_deref() == clean_quote
                            && (effective_by.is_empty() || blame.by == effective_by)
                            && blame.via.as_deref() == valid_via
                )
            });
            if dup {
                return SendArtifactResult {
                    source: target_source.to_string(),
                    added: false,
                };
            }
            push_common_provenance(&mut meta_parts);
            if let Some(tr) = req.tr.map(str::trim).filter(|t| is_valid_tr_code(t)) {
                meta_parts.push(format!("tr {}", tr.to_ascii_uppercase()));
            }
            let q_str = clean_quote
                .map(|q| format!(" \"{}\"", q.replace('\\', "\\\\").replace('"', "\\\"")))
                .unwrap_or_default();
            let tag_str = if merged_tags.is_empty() {
                String::new()
            } else {
                format!(" {}", merged_tags.join(" "))
            };
            let meta_str = if meta_parts.is_empty() {
                String::new()
            } else {
                format!(" [{}]", meta_parts.join(", "))
            };
            let st_part = if style == "none" {
                if merged_tags.is_empty() {
                    return SendArtifactResult {
                        source: target_source.to_string(),
                        added: false,
                    };
                }
                String::new()
            } else {
                format!(" {style}")
            };
            format!("  mark{st_part}{q_str}{tag_str}{meta_str}")
        }
        _ => {
            return SendArtifactResult {
                source: target_source.to_string(),
                added: false,
            };
        }
    };

    SendArtifactResult {
        source: insert_into_ref_block(target_source, &canon_ref, &stmt),
        added: true,
    }
}

pub fn apply_gui_read(
    source: &str,
    ref_str: &str,
    date: &str,
    plan: Option<&str>,
    actor: &str,
) -> String {
    let actor_decoded = decode_actor_wire_full(actor.trim());
    let actor = actor_decoded.as_ref();
    let plan_norm = plan.map(str::trim).filter(|s| !s.is_empty());
    let doc = parse_document(source);
    let mut matching_lines = Vec::new();
    for a in &doc.artifacts {
        if let Artifact::Read {
            line,
            ref_str: r_ref,
            date: r_date,
            plan: r_plan,
            tags: r_tags,
            blame,
            ..
        } = a
        {
            if r_ref == ref_str
                && r_plan.as_deref() == plan_norm
                && r_tags.is_empty()
                && blame.by == actor
                && blame.via.is_none()
                && blame.status == "verified"
            {
                if r_date == date {
                    return source.to_string();
                }
                matching_lines.push(*line);
            }
        }
    }
    if let Some(&last_line) = matching_lines.last() {
        let mut lines = split_lines_owned(source);
        let idx = last_line.saturating_sub(1);
        if let Some(orig) = lines.get(idx) {
            let (indent, body, bracket, comment_suffix) = split_statement_parts(orig);
            let suffix = if bracket.is_empty() {
                String::new()
            } else {
                format!(" {bracket}")
            };
            let lead = if indent.is_empty() { "  " } else { indent };
            lines[idx] = format!("{lead}{body}, {date}{suffix}{comment_suffix}");
            return lines.join("\n");
        }
    }
    let mut meta_parts = Vec::new();
    if let Some(p) = plan_norm {
        meta_parts.push(format!("plan \"{p}\""));
    }
    if doc.header.by.as_deref() != Some(actor) {
        meta_parts.push(format!("by {}", format_actor(actor)));
    }
    let suffix = if meta_parts.is_empty() {
        String::new()
    } else {
        format!(" [{}]", meta_parts.join(", "))
    };
    insert_into_ref_block(source, ref_str, &format!("  read {date}{suffix}"))
}

fn strip_leading_quoted_note(body: &str) -> &str {
    if let Some(rest) = body.strip_prefix("note:") {
        return rest;
    }
    let Some(after_kw) = body.strip_prefix("note") else {
        return body;
    };
    let rest = after_kw.trim_start();
    if !rest.starts_with('"') {
        return rest;
    }
    let bytes = rest.as_bytes();
    let mut i = 1;
    while i < bytes.len() {
        if bytes[i] == b'\\' {
            i += 2;
            continue;
        }
        if bytes[i] == b'"' {
            return &rest[i + 1..];
        }
        i += 1;
    }
    ""
}

pub fn update_note_lines(
    source: &str,
    start_line: usize,
    end_line: usize,
    next_text: &str,
) -> String {
    let cleaned = next_text.trim();
    if cleaned.is_empty() {
        return delete_lines(source, start_line, end_line);
    }
    let mut lines = split_lines_owned(source);
    let s_idx = start_line.saturating_sub(1);
    if s_idx >= lines.len() {
        return source.to_string();
    }
    let count = end_line
        .saturating_sub(start_line)
        .saturating_add(1)
        .max(1)
        .min(lines.len() - s_idx);
    let orig_header = lines[s_idx].clone();
    let (_, body, bracket, comment_suffix) = split_statement_parts(&orig_header);
    let meta_str = if bracket.is_empty() {
        String::new()
    } else {
        format!(" {bracket}")
    };

    let after_content = strip_leading_quoted_note(&body);
    let mut tags_set = BTreeSet::new();
    for tok in after_content.split_whitespace() {
        if tok.starts_with('#') {
            tags_set.insert(tok.to_string());
        }
    }
    let tag_str = if tags_set.is_empty() {
        String::new()
    } else {
        format!(
            " {}",
            tags_set.into_iter().collect::<Vec<_>>().join(" ")
        )
    };

    let mut replacement: Vec<String> = vec![format!("  note:{tag_str}{meta_str}{comment_suffix}")];
    let normalized = next_text.replace("\r\n", "\n");
    let body_trimmed = normalized.trim_matches('\n');
    for l in body_trimmed.split('\n') {
        let t = l.trim_end();
        if t.trim().is_empty() {
            replacement.push(String::new());
        } else {
            replacement.push(format!("    {t}"));
        }
    }

    lines.splice(s_idx..s_idx + count, replacement);
    lines.join("\n")
}

pub fn delete_lines(source: &str, start_line: usize, end_line: usize) -> String {
    let mut lines = split_lines_owned(source);
    let s_idx = start_line.saturating_sub(1);
    if s_idx >= lines.len() {
        return source.to_string();
    }
    let count = end_line
        .saturating_sub(start_line)
        .saturating_add(1)
        .max(1)
        .min(lines.len() - s_idx);
    lines.drain(s_idx..s_idx + count);

    // Clean up an orphaned `@REF` header if deleting its last child left it empty
    // (skip blank lines so `@ROM.8.1\n\n  note:` is never mistaken for an empty block!).
    if s_idx > 0 && lines[s_idx - 1].trim().starts_with('@') {
        let has_remaining_child = lines[s_idx..]
            .iter()
            .find_map(|next| {
                let t = next.trim();
                if t.is_empty() {
                    None
                } else {
                    Some(next.starts_with(' ') || next.starts_with('\t'))
                }
            })
            .unwrap_or(false);
        if !has_remaining_child {
            lines.remove(s_idx - 1);
        }
    }

    let joined = lines.join("\n");
    let mut collapsed = String::with_capacity(joined.len() + 1);
    let mut nl_run = 0usize;
    for ch in joined.chars() {
        if ch == '\n' {
            nl_run += 1;
            if nl_run <= 2 {
                collapsed.push('\n');
            }
        } else {
            nl_run = 0;
            collapsed.push(ch);
        }
    }
    format!("{}\n", collapsed.trim())
}

pub fn verify_line(source: &str, line_num: usize, verifier: &str, date: &str) -> String {
    let mut lines = split_lines_owned(source);
    let idx = line_num.saturating_sub(1);
    if idx >= lines.len() {
        return source.to_string();
    }

    // Never auto-stamp or normalize lines on or inside a fenced draft block (::: ... :::).
    if draft_fence_position(&lines, idx) != DraftFencePos::Outside {
        return source.to_string();
    }
    let orig = lines[idx].clone();
    let wire_verifier = format_actor(verifier);
    let (indent, body, bracket, comment_suffix) = split_statement_parts(&orig);
    if body.starts_with("- ") {
        // Shorthand bullet note: lift to canonical `note:` header so `[verified ...]` is valid syntax.
        lines[idx] = format!("{indent}note: [verified {wire_verifier} {date}]{comment_suffix}\n{indent}  {body}");
        return lines.join("\n");
    }
    if !bracket.is_empty() {
        let inner = &bracket[1..bracket.len() - 1];
        let mut parts: Vec<String> = split_meta_csv(inner)
            .into_iter()
            .filter(|p| !p.is_empty() && !p.starts_with("status ") && !p.starts_with("verified "))
            .map(str::to_string)
            .collect();
        parts.push(format!("verified {wire_verifier} {date}"));
        lines[idx] = format!("{indent}{body} [{}]{comment_suffix}", parts.join(", "));
    } else {
        lines[idx] = format!("{indent}{body} [verified {wire_verifier} {date}]{comment_suffix}");
    }
    lines.join("\n")
}

fn normalize_ws_lower(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

pub fn apply_rule(
    source: &str,
    rule_name: &str,
    where_expr: &str,
    style: &str,
    actor: &str,
    tags: &[String],
) -> String {
    let clean_name = rule_name.trim().replace('"', "'");
    let final_name = if clean_name.is_empty() {
        "Custom Study Layer"
    } else {
        clean_name.as_str()
    };
    let clean_where = where_expr.trim();
    if clean_where.is_empty() {
        return source.to_string();
    }
    let actor_decoded = decode_actor_wire_full(actor.trim());
    let actor = actor_decoded.as_ref();
    let doc = parse_document(source);
    let norm_where = normalize_ws_lower(clean_where);

    let mut clean_tags = BTreeSet::new();
    for raw in tags {
        let t = raw.trim();
        if t.is_empty() {
            continue;
        }
        let prefixed = if t.starts_with('#') {
            t.to_string()
        } else {
            let slug: String = t
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
                .map(|c| c.to_ascii_lowercase())
                .collect();
            format!("#{slug}")
        };
        if prefixed.len() > 1 {
            clean_tags.insert(prefixed);
        }
    }
    let tag_suffix = if clean_tags.is_empty() {
        String::new()
    } else {
        format!(
            " {}",
            clean_tags.iter().cloned().collect::<Vec<_>>().join(" ")
        )
    };

    // Smart upsert: update style/tags in place if an identical human rule already exists
    if let Some(existing) = doc.rules.iter().find(|r| {
        r.blame.actor_kind == ActorKind::Human
            && r.blame.by == actor
            && r.style.is_some()
            && normalize_ws_lower(&r.where_expr) == norm_where
    }) {
        let mut lines = split_lines_owned(source);
        let lo = existing.line.saturating_sub(1);
        let hi = existing.end_line.min(lines.len());
        for line in &mut lines[lo..hi] {
            let indent_len = line
                .bytes()
                .take_while(|b| *b == b' ' || *b == b'\t')
                .count();
            let rest = &line[indent_len..];
            if let Some(after_mark) = rest.strip_prefix("mark") {
                let ws_len = after_mark
                    .bytes()
                    .take_while(|b| *b == b' ' || *b == b'\t')
                    .count();
                if ws_len > 0 {
                    let after_ws = &after_mark[ws_len..];
                    let tok_len = after_ws
                        .bytes()
                        .take_while(|b| !b.is_ascii_whitespace())
                        .count();
                    if tok_len > 0 {
                        let existing_tail = after_ws[tok_len..].trim();
                        let preserved_tags = if !clean_tags.is_empty() {
                            tag_suffix.clone()
                        } else if !existing_tail.is_empty() {
                            format!(" {existing_tail}")
                        } else {
                            String::new()
                        };
                        let indent = &line[..indent_len];
                        *line = format!("{indent}mark {style}{preserved_tags}");
                        return lines.join("\n");
                    }
                }
            }
        }
    }

    let meta = if doc.header.by.as_deref() != Some(actor) {
        format!(" [by {}]", format_actor(actor))
    } else {
        String::new()
    };
    let rule_block = format!("rule \"{final_name}\"{meta}\n  where {clean_where}\n  mark {style}{tag_suffix}");
    append_top_level_block_above_trailing_drafts(source, &rule_block)
}

pub fn append_ref_to_chain(source: &str, chain_name: &str, ref_str: &str, actor: &str) -> String {
    let clean_name = chain_name.trim().trim_matches('"').trim();
    if clean_name.is_empty() {
        return source.to_string();
    }
    let mut lines = split_lines_owned(source);
    let needle = format!("chain \"{}\"", clean_name.to_ascii_lowercase());
    for i in 0..lines.len() {
        let trimmed = lines[i].trim();
        if trimmed.to_ascii_lowercase().starts_with(&needle) {
            let mut j = i + 1;
            while j < lines.len()
                && (lines[j].starts_with(' ') || lines[j].starts_with('\t'))
                && !lines[j].trim().is_empty()
            {
                j += 1;
            }
            let target_idx = j - 1;
            if target_idx > i {
                let (code_part, inline_comment) =
                    crate::parser::split_inline_comment(&lines[target_idx]);
                let updated = match inline_comment {
                    Some(c) => format!("{} -> {ref_str} {c}", code_part.trim_end()),
                    None => format!("{} -> {ref_str}", code_part.trim_end()),
                };
                lines[target_idx] = updated;
            } else {
                lines.insert(i + 1, format!("  {ref_str}"));
            }
            return lines.join("\n");
        }
    }
    let actor_decoded = decode_actor_wire_full(actor.trim());
    let actor = actor_decoded.as_ref();
    let doc = parse_document(source);
    let meta = if doc.header.by.as_deref() != Some(actor) {
        format!(" [by {}]", format_actor(actor))
    } else {
        String::new()
    };
    let chain_block = format!("chain \"{clean_name}\"{meta}\n  {ref_str}");
    append_top_level_block_above_trailing_drafts(source, &chain_block)
}

pub fn apply_diagnostic_fix(source: &str, code: &str, line_num: usize, default_actor: &str) -> String {
    apply_diagnostic_fix_dated(source, code, line_num, default_actor, None)
}

pub fn apply_diagnostic_fix_dated(
    source: &str,
    code: &str,
    line_num: usize,
    default_actor: &str,
    date: Option<&str>,
) -> String {
    let mut lines = split_lines_owned(source);
    let idx = line_num.saturating_sub(1);
    let fixed = match code {
        "E001" => format!("by {}\n{source}", format_actor(default_actor)),
        "E003" | "W005" => {
            if idx >= lines.len() {
                return source.to_string();
            }
            let trimmed = lines[idx].trim();
            if trimmed.starts_with("status ") && trimmed.split_whitespace().count() == 2 {
                lines.remove(idx);
                return lines.join("\n");
            }
            let orig = lines[idx].clone();
            let (indent, body, bracket, comment_suffix) = split_statement_parts(&orig);
            if !bracket.is_empty() {
                let inner = &bracket[1..bracket.len() - 1];
                let kept: Vec<&str> = split_meta_csv(inner)
                    .into_iter()
                    .filter(|p| !p.is_empty() && !p.starts_with("status "))
                    .collect();
                lines[idx] = if kept.is_empty() {
                    format!("{indent}{body}{comment_suffix}")
                } else {
                    format!("{indent}{body} [{}]{comment_suffix}", kept.join(", "))
                };
                lines.join("\n")
            } else {
                source.to_string()
            }
        }
        "E007" => {
            if idx < lines.len() {
                let trimmed = lines[idx].trim();
                if trimmed.as_bytes().get(..4).is_some_and(|b| b.eq_ignore_ascii_case(b"v11n")) {
                    lines[idx] = "v11n eng".to_string();
                    return lines.join("\n");
                }
            }
            source.to_string()
        }
        "W002" => {
            if idx >= lines.len() {
                return source.to_string();
            }
            let trimmed = lines[idx].trim();
            if trimmed.starts_with("translation ") && trimmed.split_whitespace().count() == 2 {
                lines.remove(idx);
                return lines.join("\n");
            }
            source.to_string()
        }
        "W003" => format_document(source),
        _ => format_document(source),
    };
    if let Some(d) = date.map(str::trim).filter(|d| is_valid_iso_date(d)) {
        if line_num > 0 {
            return stamp_statement_line_date(&fixed, line_num, d);
        }
    }
    fixed
}

// ---------------------------------------------------------------------------
// Chapter & Book Scoped Raw `.leaf` Script Slicing & Splicing
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SegmentKind {
    Header,
    Anchor,
    Other,
}

struct TopLevelSegment {
    kind: SegmentKind,
    start_line: usize,
    end_line: usize,
    raw_anchor: Option<String>,
    matches_scope: bool,
}

fn is_block_start(line: &str) -> bool {
    if line.starts_with('@') || crate::parser::draft_fence_open_col0(line).is_some() {
        return true;
    }
    let low = line.to_ascii_lowercase();
    low.starts_with("chain ") || low.starts_with("chain\t") || low.starts_with("rule ") || low.starts_with("rule\t")
}

/// Extracts a canonical passage hint from a column-0 draft fence opening line
/// (e.g. `::: Hag 1 #sermon` -> `Some("HAG.1")`) so chapter/book scoped Raw views keep matching drafts visible.
fn draft_fence_scope_anchor(line: &str) -> Option<String> {
    let (_, raw_hint) = crate::parser::draft_fence_open_col0(line)?;
    if raw_hint.is_empty() {
        return None;
    }
    let ref_tokens: Vec<&str> = raw_hint
        .split_whitespace()
        .filter(|tok| !tok.starts_with('#'))
        .collect();
    if ref_tokens.is_empty() {
        return None;
    }
    let candidate = ref_tokens.join(" ");
    let clean = candidate.trim().trim_start_matches('@').trim();
    parse_ref(clean).map(|p| p.canonical)
}

fn split_lines_borrowed(source: &str) -> Vec<&str> {
    source
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect()
}

/// Fast canonical prefix extractor for `@BOOK.CH...` anchors (e.g. `GEN.1.1-5` -> `Some("GEN")`).
/// Returns `None` for non-canonical/prose anchors (`Romans 8:1`) so callers fall back to `parse_ref`.
fn fast_canonical_book_code(raw_anchor: &str) -> Option<&str> {
    let bytes = raw_anchor.as_bytes();
    if bytes.len() < 2 {
        return None;
    }
    let mut end = 0usize;
    while end < bytes.len() && end < 4 {
        let b = bytes[end];
        if b.is_ascii_uppercase() || b.is_ascii_digit() {
            end += 1;
        } else {
            break;
        }
    }
    if end < 2 || end > 3 {
        return None;
    }
    if end == bytes.len() || bytes[end] == b'.' {
        Some(&raw_anchor[..end])
    } else {
        None
    }
}

fn anchor_matches_chapter(raw_anchor: &str, chapter_ref: &str) -> bool {
    let mut parts = chapter_ref.split('.');
    let Some(chap_book) = parts.next() else {
        return false;
    };
    let Some(chap_num) = parts.next().and_then(|s| s.parse::<u16>().ok()) else {
        return false;
    };
    if let Some(fast_book) = fast_canonical_book_code(raw_anchor) {
        if fast_book != chap_book {
            return false;
        }
    }
    let Some(parsed) = parse_ref(raw_anchor) else {
        return false;
    };
    if parsed.book != chap_book {
        return false;
    }
    let Some(start_ch) = parsed.chapter else {
        return false;
    };
    let end_ch = parsed.end_chapter.unwrap_or(start_ch);
    chap_num >= start_ch && chap_num <= end_ch
}

fn anchor_matches_book(raw_anchor: &str, book_ref: &str) -> bool {
    let book_code = book_ref
        .split('.')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_uppercase();
    if book_code.is_empty() {
        return false;
    }
    if let Some(fast_book) = fast_canonical_book_code(raw_anchor) {
        return fast_book == book_code;
    }
    parse_ref(raw_anchor).is_some_and(|p| p.book == book_code)
}

fn anchor_matches_chapters_list(raw_anchor: &str, targets: &[(&str, u16)]) -> bool {
    if targets.is_empty() {
        return false;
    }
    if let Some(fast_book) = fast_canonical_book_code(raw_anchor) {
        if !targets.iter().any(|(b, _)| *b == fast_book) {
            return false;
        }
    }
    let Some(parsed) = parse_ref(raw_anchor) else {
        return false;
    };
    // Include book-level notes (@ROM) for any visible book
    let Some(start_ch) = parsed.chapter else {
        return targets.iter().any(|(b, _)| *b == parsed.book);
    };
    let end_ch = parsed.end_chapter.unwrap_or(start_ch);
    targets
        .iter()
        .any(|(b, ch)| *b == parsed.book && *ch >= start_ch && *ch <= end_ch)
}

fn is_single_chapter_or_book_ref(p: &ParsedRef) -> bool {
    p.chapter.is_none()
        || (p.verse_start.is_none() && p.end_chapter.unwrap_or(p.chapter.unwrap_or(0)) == p.chapter.unwrap_or(0))
}

fn anchor_matches_parsed_ref(raw_anchor: &str, target: &ParsedRef) -> bool {
    if let Some(fast_book) = fast_canonical_book_code(raw_anchor) {
        if fast_book != target.book {
            return false;
        }
    }
    let Some(parsed) = parse_ref(raw_anchor) else {
        return false;
    };
    if parsed.book != target.book {
        return false;
    }
    if is_single_chapter_or_book_ref(target) {
        return parsed.canonical == target.canonical;
    }
    if is_single_chapter_or_book_ref(&parsed) {
        return false;
    }
    ref_overlaps(&parsed.canonical, &target.canonical)
}

fn collect_rule_scope_first_chapter(
    ast: &WhereAst,
    target_book: &str,
    first_chap: &mut Option<String>,
) -> bool {
    let check_scope = |val: &str, first_chap: &mut Option<String>| -> bool {
        let s = val.trim();
        if s.is_empty() {
            return false;
        }
        if s.eq_ignore_ascii_case("OT") || s.eq_ignore_ascii_case("NT") || s.eq_ignore_ascii_case("DC") {
            if !target_book.is_empty()
                && lookup_book(target_book).is_some_and(|b| b.testament.eq_ignore_ascii_case(s))
            {
                return true;
            }
            if first_chap.is_none() {
                if let Some(b) = BOOKS.iter().find(|b| b.testament.eq_ignore_ascii_case(s)) {
                    *first_chap = Some(format!("{}.1", b.code));
                }
            }
            return false;
        }
        if let Some(parsed) = parse_ref(s) {
            if !target_book.is_empty() && parsed.book == target_book {
                return true;
            }
            if first_chap.is_none() {
                *first_chap = Some(format!("{}.{}", parsed.book, parsed.chapter.unwrap_or(1)));
            }
            return false;
        }
        if !target_book.is_empty()
            && lookup_book(target_book).is_some_and(|b| book_matches_section(b, s))
        {
            return true;
        }
        if first_chap.is_none() {
            if let Some(b) = BOOKS.iter().find(|b| book_matches_section(b, s)) {
                *first_chap = Some(format!("{}.1", b.code));
            }
        }
        false
    };

    match ast {
        WhereAst::And(l, r) | WhereAst::Or(l, r) => {
            collect_rule_scope_first_chapter(l, target_book, first_chap)
                || collect_rule_scope_first_chapter(r, target_book, first_chap)
        }
        WhereAst::Cmp { field, op, rhs }
            if matches!(op, CompareOp::Eq | CompareOp::In)
                && matches!(
                    field.to_ascii_lowercase().as_str(),
                    "ref" | "book" | "testament" | "section"
                ) =>
        {
            match rhs {
                RhsValue::Scalar(s) => check_scope(s, first_chap),
                RhsValue::List(vs) => vs.iter().any(|v| check_scope(v, first_chap)),
                RhsValue::Regex { .. } => false,
            }
        }
        _ => false,
    }
}

/// Zero-copy fast scan returning the first valid chapter (`BOOK.CH`) in `source` when
/// `current_book` has no matching blocks in `source`, or `""` when `current_book` already has entries.
pub fn first_chapter_in_source(source: &str, current_book: &str) -> String {
    let target_book = current_book.trim().to_ascii_uppercase();
    let mut first_chap: Option<String> = None;
    let mut has_rules = false;
    for raw_line in source.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let bytes = line.as_bytes();
        if bytes.is_empty() || bytes[0] == b' ' || bytes[0] == b'\t' || bytes[0] == b'#' {
            continue;
        }
        if bytes[0] == b'@' {
            let after_at = &line[1..];
            let raw_anchor = after_at.split(" #").next().unwrap_or(after_at).trim();
            if let Some(fast_book) = fast_canonical_book_code(raw_anchor) {
                if !target_book.is_empty() && fast_book == target_book {
                    return String::new();
                }
                if first_chap.is_some() {
                    continue;
                }
            }
            if let Some(parsed) = parse_ref(raw_anchor) {
                if !target_book.is_empty() && parsed.book == target_book {
                    return String::new();
                }
                if first_chap.is_none() {
                    first_chap = Some(format!("{}.{}", parsed.book, parsed.chapter.unwrap_or(1)));
                }
            }
        } else if line.starts_with("chain ") {
            if let Some(arrow_part) = line.split(':').nth(1) {
                for tok in arrow_part.split("->") {
                    let t = tok.trim().split('[').next().unwrap_or("").trim();
                    if let Some(parsed) = parse_ref(t) {
                        if !target_book.is_empty() && parsed.book == target_book {
                            return String::new();
                        }
                        if first_chap.is_none() {
                            first_chap = Some(format!("{}.{}", parsed.book, parsed.chapter.unwrap_or(1)));
                        }
                    }
                }
            }
        } else if line.starts_with("rule ") {
            has_rules = true;
        }
    }
    if first_chap.is_some() || !has_rules {
        return first_chap.unwrap_or_default();
    }

    // Rule-only documents (e.g. Curated Study Lenses): derive jump target from rule `where` scopes.
    let mut in_rule = false;
    for raw_line in source.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indented = line.starts_with(' ') || line.starts_with('\t');
        if !indented {
            in_rule = line.starts_with("rule ");
            continue;
        }
        if !in_rule {
            continue;
        }
        if let Some(expr) = trimmed.strip_prefix("where ") {
            if let Ok(ast) = parse_where_ast(expr.trim()) {
                if collect_rule_scope_first_chapter(&ast, &target_book, &mut first_chap) {
                    return String::new();
                }
            }
        }
    }
    first_chap.unwrap_or_default()
}

/// Zero-copy fast extraction for `chapter`, `book`, and `chapters` (comma-separated) scopes.
/// Avoids cloning all lines of 40+ MB commentaries; only copies matched blocks.
fn extract_scoped_fast(
    source: &str,
    scope_kind: &str,
    scope_ref: &str,
    include_header: bool,
    include_chains_and_rules: bool,
) -> ScopedScriptSlice {
    let lines = split_lines_borrowed(source);
    let mut i = 0usize;
    let header_start = 0usize;
    while i < lines.len() && !is_block_start(lines[i]) {
        i += 1;
    }
    if i < lines.len() && is_block_start(lines[i]) {
        while i > header_start && lines[i - 1].starts_with('#') {
            i -= 1;
        }
    }

    let is_book = scope_kind.eq_ignore_ascii_case("book");
    let is_chapters = scope_kind.eq_ignore_ascii_case("chapters");
    let is_ref = scope_kind.eq_ignore_ascii_case("ref");
    let target_ref = if is_ref { parse_ref(scope_ref) } else { None };
    let chapter_targets: Vec<(&str, u16)> = if is_chapters {
        scope_ref
            .split(',')
            .filter_map(|item| {
                let mut it = item.trim().split('.');
                let b = it.next()?.trim();
                let ch = it.next()?.trim().parse::<u16>().ok()?;
                if b.is_empty() { None } else { Some((b, ch)) }
            })
            .collect()
    } else {
        Vec::new()
    };

    let mut matched_ranges: Vec<(usize, usize)> = Vec::new();
    while i < lines.len() {
        let cur = lines[i];
        if cur.trim().is_empty() {
            i += 1;
            continue;
        }
        let start = i;
        let mut anchor_idx: Option<usize> = None;
        let mut is_chain_or_rule = false;
        let mut fence_idx: Option<usize> = None;
        if cur.starts_with('@') {
            anchor_idx = Some(i);
        } else if crate::parser::draft_fence_open_col0(cur).is_some() {
            fence_idx = Some(i);
        } else if cur.starts_with('#') {
            let mut c = i;
            while c < lines.len() && lines[c].starts_with('#') {
                c += 1;
            }
            if c < lines.len() && lines[c].starts_with('@') {
                anchor_idx = Some(c);
            } else if c < lines.len() && crate::parser::draft_fence_open_col0(lines[c]).is_some() {
                fence_idx = Some(c);
            } else if c < lines.len()
                && (lines[c].starts_with("chain ") || lines[c].starts_with("rule "))
            {
                is_chain_or_rule = true;
            }
        } else if cur.starts_with("chain ") || cur.starts_with("rule ") {
            is_chain_or_rule = true;
        }

        if let Some(f_idx) = fence_idx {
            let min_colons = crate::parser::draft_fence_open_col0(lines[f_idx])
                .map(|(n, _)| n)
                .unwrap_or(3);
            i = f_idx + 1;
            while i < lines.len() {
                if crate::parser::is_draft_fence_close_with(lines[i], 0, min_colons) {
                    i += 1;
                    break;
                }
                i += 1;
            }
        } else {
            i = anchor_idx.unwrap_or(start) + 1;
            let mut in_block_draft: Option<(usize, usize)> = None;
            while i < lines.len() {
                let ln = lines[i];
                if let Some((open_ind, min_c)) = in_block_draft {
                    if crate::parser::is_draft_fence_close_with(ln, open_ind, min_c) {
                        in_block_draft = None;
                    }
                    i += 1;
                    continue;
                }
                if anchor_idx.is_some() {
                    if let Some((oi, colons, _)) = crate::parser::draft_fence_open(ln) {
                        if oi > 0 {
                            in_block_draft = Some((oi, colons));
                            i += 1;
                            continue;
                        }
                    }
                }
                let b0 = ln.as_bytes().first().copied();
                if let Some(b) = b0 {
                    if b != b' ' && b != b'\t' && !ln.trim().is_empty() {
                        let is_top_bullet = anchor_idx.is_some()
                            && b == b'-'
                            && ln
                                .strip_prefix('-')
                                .is_some_and(|r| (r.starts_with(' ') || r.starts_with('\t')) && !r.trim().is_empty());
                        if !is_top_bullet {
                            break;
                        }
                    }
                }
                i += 1;
            }
        }
        let mut end = i;
        while end > start && lines[end - 1].trim().is_empty() {
            end -= 1;
        }

        let matches = if let Some(a_idx) = anchor_idx {
            let after_at = &lines[a_idx][1..];
            let raw_anchor = after_at.split(" #").next().unwrap_or(after_at).trim();
            if is_chapters {
                anchor_matches_chapters_list(raw_anchor, &chapter_targets)
            } else if is_book {
                anchor_matches_book(raw_anchor, scope_ref)
            } else if is_ref {
                target_ref
                    .as_ref()
                    .is_some_and(|t| anchor_matches_parsed_ref(raw_anchor, t))
            } else {
                anchor_matches_chapter(raw_anchor, scope_ref)
            }
        } else if let Some(f_idx) = fence_idx {
            if let Some(hint_anchor) = draft_fence_scope_anchor(lines[f_idx]) {
                if is_chapters {
                    anchor_matches_chapters_list(&hint_anchor, &chapter_targets)
                } else if is_book {
                    anchor_matches_book(&hint_anchor, scope_ref)
                } else if is_ref {
                    target_ref
                        .as_ref()
                        .is_some_and(|t| anchor_matches_parsed_ref(&hint_anchor, t))
                } else {
                    anchor_matches_chapter(&hint_anchor, scope_ref)
                }
            } else {
                false
            }
        } else {
            !is_ref && include_chains_and_rules && is_chain_or_rule
        };

        if matches {
            matched_ranges.push((start, end));
        }
    }

    if matched_ranges.is_empty() {
        return ScopedScriptSlice {
            text: String::new(),
            line_map: Vec::new(),
            block_count: 0,
        };
    }

    let mut out = String::new();
    let mut line_map = Vec::new();
    if include_header {
        let hdr = leaf_header_prefix(source);
        if !hdr.is_empty() {
            out.push_str(&hdr);
            out.push_str("\n\n");
        }
    }
    for (idx, &(s, e)) in matched_ranges.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
            if !include_header {
                line_map.push(None);
            }
        }
        for li in s..e {
            out.push_str(lines[li]);
            out.push('\n');
            if !include_header {
                line_map.push(Some(li + 1));
            }
        }
    }
    if out.ends_with('\n') && !include_header {
        out.pop();
    }
    ScopedScriptSlice {
        text: out,
        line_map,
        block_count: matched_ranges.len(),
    }
}

fn partition_top_level_segments<F>(lines: &[String], matches_anchor: F) -> Vec<TopLevelSegment>
where
    F: Fn(&str) -> bool,
{
    let mut segments = Vec::new();
    let mut i = 0;
    let header_start = 0;
    while i < lines.len() && !is_block_start(&lines[i]) {
        i += 1;
    }
    if i < lines.len() && is_block_start(&lines[i]) {
        while i > header_start && lines[i - 1].starts_with('#') {
            i -= 1;
        }
    }
    let mut header_end = i;
    while header_end > header_start && lines[header_end - 1].trim().is_empty() {
        header_end -= 1;
    }
    if header_end > header_start {
        segments.push(TopLevelSegment {
            kind: SegmentKind::Header,
            start_line: header_start,
            end_line: header_end,
            raw_anchor: None,
            matches_scope: false,
        });
    }

    while i < lines.len() {
        if lines[i].trim().is_empty() {
            i += 1;
            continue;
        }
        let start = i;
        let mut anchor_idx: Option<usize> = None;
        let mut fence_idx: Option<usize> = None;
        if lines[i].starts_with('@') {
            anchor_idx = Some(i);
        } else if crate::parser::draft_fence_open_col0(&lines[i]).is_some() {
            fence_idx = Some(i);
        } else if lines[i].starts_with('#') {
            let mut c = i;
            while c < lines.len() && lines[c].starts_with('#') {
                c += 1;
            }
            if c < lines.len() && lines[c].starts_with('@') {
                anchor_idx = Some(c);
            } else if c < lines.len() && crate::parser::draft_fence_open_col0(&lines[c]).is_some() {
                fence_idx = Some(c);
            }
        }

        if let Some(f_idx) = fence_idx {
            let min_colons = crate::parser::draft_fence_open_col0(&lines[f_idx])
                .map(|(n, _)| n)
                .unwrap_or(3);
            i = f_idx + 1;
            while i < lines.len() {
                if crate::parser::is_draft_fence_close_with(&lines[i], 0, min_colons) {
                    i += 1;
                    break;
                }
                i += 1;
            }
        } else {
            i = anchor_idx.unwrap_or(start) + 1;
            let mut in_block_draft: Option<(usize, usize)> = None;
            while i < lines.len() {
                let cur = &lines[i];
                if let Some((open_ind, min_c)) = in_block_draft {
                    if crate::parser::is_draft_fence_close_with(cur, open_ind, min_c) {
                        in_block_draft = None;
                    }
                    i += 1;
                    continue;
                }
                if anchor_idx.is_some() {
                    if let Some((oi, colons, _)) = crate::parser::draft_fence_open(cur) {
                        if oi > 0 {
                            in_block_draft = Some((oi, colons));
                            i += 1;
                            continue;
                        }
                    }
                }
                if !cur.trim().is_empty() && !cur.starts_with(' ') && !cur.starts_with('\t') {
                    let is_top_bullet = anchor_idx.is_some()
                        && cur
                            .strip_prefix('-')
                            .is_some_and(|r| (r.starts_with(' ') || r.starts_with('\t')) && !r.trim().is_empty());
                    if !is_top_bullet {
                        break;
                    }
                }
                i += 1;
            }
        }
        let mut end = i;
        while end > start && lines[end - 1].trim().is_empty() {
            end -= 1;
        }

        if let Some(a_idx) = anchor_idx {
            let after_at = &lines[a_idx][1..];
            let raw_anchor = after_at
                .split(" #")
                .next()
                .unwrap_or(after_at)
                .trim();
            segments.push(TopLevelSegment {
                kind: SegmentKind::Anchor,
                start_line: start,
                end_line: end,
                raw_anchor: Some(raw_anchor.to_string()),
                matches_scope: matches_anchor(raw_anchor),
            });
        } else if let Some(f_idx) = fence_idx {
            let hint_anchor = draft_fence_scope_anchor(&lines[f_idx]);
            let matches_scope = hint_anchor.as_deref().is_some_and(&matches_anchor);
            segments.push(TopLevelSegment {
                kind: SegmentKind::Other,
                start_line: start,
                end_line: end,
                raw_anchor: hint_anchor,
                matches_scope,
            });
        } else {
            segments.push(TopLevelSegment {
                kind: SegmentKind::Other,
                start_line: start,
                end_line: end,
                raw_anchor: None,
                matches_scope: false,
            });
        }
    }
    segments
}

#[derive(Debug, Clone)]
pub struct ScopedScriptSlice {
    pub text: String,
    pub line_map: Vec<Option<usize>>,
    pub block_count: usize,
}

impl ScopedScriptSlice {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.text.len() + self.line_map.len() * 5 + 64);
        out.push_str("{\"text\":");
        push_json_escaped(&mut out, &self.text);
        out.push_str(",\"lineMap\":[");
        for (i, ln) in self.line_map.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            match ln {
                Some(n) => push_json_usize(&mut out, *n),
                None => out.push_str("null"),
            }
        }
        out.push_str("],\"blockCount\":");
        push_json_usize(&mut out, self.block_count);
        out.push('}');
        out
    }
}

fn normalize_scope_query(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with('#') && trimmed.len() > 1 && !trimmed.chars().any(char::is_whitespace) {
        return format!("artifacts where tag = {trimmed}");
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2
        && bytes.len() <= 6
        && matches!(bytes[0], b'G' | b'H' | b'g' | b'h')
        && bytes[1..].iter().all(|b| b.is_ascii_digit())
    {
        return format!("verses where strongs = {}", trimmed.to_ascii_uppercase());
    }
    lift_query(trimmed).unwrap_or_else(|| trimmed.to_string())
}

fn partition_segments_for_scope(
    source: &str,
    lines: &[String],
    scope_kind: &str,
    scope_ref: &str,
    active_tr: &str,
    corpus: Option<&CorpusIndex>,
) -> Vec<TopLevelSegment> {
    if scope_kind.eq_ignore_ascii_case("query") {
        let mut segments = partition_top_level_segments(lines, |_| false);
        let effective = normalize_scope_query(scope_ref);
        if effective.is_empty() {
            return segments;
        }
        let doc = parse_document(source);
        let res = evaluate_query_with_index(&effective, &doc, active_tr, corpus, false);
        if !res.ok || res.items.is_empty() {
            return segments;
        }
        let mut matched_lines: Vec<usize> = Vec::new();
        let mut matched_refs: Vec<String> = Vec::new();
        for item in &res.items {
            if let Some(ln) = item.source_line {
                matched_lines.push(ln);
            } else if !item.ref_str.is_empty() {
                matched_refs.push(item.ref_str.clone());
            }
        }
        for seg in &mut segments {
            if seg.kind == SegmentKind::Header {
                continue;
            }
            let start_1 = seg.start_line + 1;
            let end_1 = seg.end_line;
            if matched_lines.iter().any(|&ln| ln >= start_1 && ln <= end_1) {
                seg.matches_scope = true;
                continue;
            }
            if !matched_refs.is_empty() {
                if let Some(anchor_raw) = seg.raw_anchor.as_deref() {
                    if let Some(parsed) = parse_ref(anchor_raw) {
                        if matched_refs.iter().any(|r| ref_overlaps(&parsed.canonical, r)) {
                            seg.matches_scope = true;
                        }
                    }
                }
            }
        }
        segments
    } else if scope_kind.eq_ignore_ascii_case("book") {
        partition_top_level_segments(lines, |raw| anchor_matches_book(raw, scope_ref))
    } else if scope_kind.eq_ignore_ascii_case("ref") {
        let target = parse_ref(scope_ref);
        partition_top_level_segments(lines, |raw| {
            target
                .as_ref()
                .is_some_and(|t| anchor_matches_parsed_ref(raw, t))
        })
    } else {
        partition_top_level_segments(lines, |raw| anchor_matches_chapter(raw, scope_ref))
    }
}

pub fn extract_scoped_script(
    source: &str,
    scope_kind: &str,
    scope_ref: &str,
) -> ScopedScriptSlice {
    extract_scoped_script_with_corpus(source, scope_kind, scope_ref, "BSB", None)
}

pub fn extract_scoped_script_with_corpus(
    source: &str,
    scope_kind: &str,
    scope_ref: &str,
    active_tr: &str,
    corpus: Option<&CorpusIndex>,
) -> ScopedScriptSlice {
    if !scope_kind.eq_ignore_ascii_case("query") {
        return extract_scoped_fast(source, scope_kind, scope_ref, false, false);
    }
    let lines = split_lines_owned(source);
    let segments = partition_segments_for_scope(source, &lines, scope_kind, scope_ref, active_tr, corpus);
    let matched: Vec<&TopLevelSegment> = segments.iter().filter(|s| s.matches_scope).collect();
    if matched.is_empty() {
        return ScopedScriptSlice {
            text: String::new(),
            line_map: Vec::new(),
            block_count: 0,
        };
    }
    let mut out_lines = Vec::new();
    let mut line_map = Vec::new();
    for (idx, seg) in matched.iter().enumerate() {
        if idx > 0 {
            out_lines.push(String::new());
            line_map.push(None);
        }
        for li in seg.start_line..seg.end_line {
            out_lines.push(lines[li].clone());
            line_map.push(Some(li + 1));
        }
    }
    ScopedScriptSlice {
        text: out_lines.join("\n"),
        line_map,
        block_count: matched.len(),
    }
}

fn leaf_header_prefix(source: &str) -> String {
    let mut out = Vec::new();
    for raw_line in source.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if line.starts_with('@')
            || crate::parser::draft_fence_open_col0(line).is_some()
            || line.starts_with("chain ")
            || line.starts_with("rule ")
        {
            break;
        }
        let low = trimmed.to_ascii_lowercase();
        if low.starts_with("title ")
            || low.starts_with("v11n ")
            || low.starts_with("by ")
            || low.starts_with("date ")
        {
            out.push(trimmed.to_string());
        }
    }
    out.join("\n")
}

pub(crate) fn wrap_slice_with_header(full_source: &str, slice_text: &str) -> String {
    let hdr = leaf_header_prefix(full_source);
    let has_by = hdr
        .lines()
        .any(|l| l.trim().to_ascii_lowercase().starts_with("by "));
    let eff_hdr = if hdr.is_empty() {
        "by human:reader".to_string()
    } else if has_by {
        hdr
    } else {
        format!("{hdr}\nby human:reader")
    };
    format!("{eff_hdr}\n\n{slice_text}\n")
}

pub(crate) fn strip_header_directives_only(source: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    let mut in_header = true;
    for raw_line in source.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if in_header {
            let trimmed = line.trim();
            let low = trimmed.to_ascii_lowercase();
            if low.starts_with("title ")
                || low.starts_with("v11n ")
                || low.starts_with("by ")
                || low.starts_with("date ")
            {
                continue;
            }
            if trimmed.is_empty() && out.is_empty() {
                continue;
            }
            if line.starts_with('@')
                || crate::parser::draft_fence_open_col0(line).is_some()
                || low.starts_with("chain ")
                || low.starts_with("rule ")
            {
                in_header = false;
            }
        }
        out.push(line);
    }
    out.join("\n").trim_end().to_string()
}

fn has_empty_ref_block(source: &str) -> bool {
    let mut open_ref = false;
    let mut has_body = false;
    for raw in source.split('\n') {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let is_top_level = !line.starts_with(' ') && !line.starts_with('\t');
        if is_top_level {
            if open_ref
                && trimmed
                    .strip_prefix('-')
                    .is_some_and(|r| (r.starts_with(' ') || r.starts_with('\t')) && !r.trim().is_empty())
            {
                has_body = true;
                continue;
            }
            if open_ref && !has_body {
                return true;
            }
            open_ref = trimmed.starts_with('@');
            has_body = false;
        } else if open_ref {
            has_body = true;
        }
    }
    open_ref && !has_body
}

#[derive(Debug, Clone)]
pub struct ScopedFormatResult {
    pub text: String,
    pub changed: bool,
    pub preserve_lines: bool,
    pub has_convert_drafts: bool,
}

impl ScopedFormatResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.text.len() + 96);
        out.push_str("{\"text\":");
        push_json_escaped(&mut out, &self.text);
        out.push_str(",\"changed\":");
        out.push_str(if self.changed { "true" } else { "false" });
        out.push_str(",\"preserveLines\":");
        out.push_str(if self.preserve_lines { "true" } else { "false" });
        out.push_str(",\"hasConvertDrafts\":");
        out.push_str(if self.has_convert_drafts { "true" } else { "false" });
        out.push('}');
        out
    }
}

/// Formats and orders ONLY `slice_text` (a scoped chapter/book/query editor view) using the
/// document's real header directives (`title`/`v11n`/`by`/`date`) from `full_source` so blame
/// and date elision stay consistent with full-file formatting without touching blocks outside
/// the active view.
pub fn format_scoped_slice(
    full_source: &str,
    slice_text: &str,
    mode: OrderMode,
) -> ScopedFormatResult {
    let slice_norm = slice_text.replace("\r\n", "\n");
    if slice_norm.trim().is_empty() {
        return ScopedFormatResult {
            text: String::new(),
            changed: false,
            preserve_lines: false,
            has_convert_drafts: false,
        };
    }
    let wrapped = wrap_slice_with_header(full_source, &slice_norm);
    let doc = parse_document(&wrapped);
    let has_convert_drafts = doc.diagnostics.iter().any(|d| d.code == "W007");
    let preserve_lines = doc.diagnostics.iter().any(|d| d.severity == "error")
        || has_empty_ref_block(&slice_norm);
    let formatted = if preserve_lines {
        format_document(&slice_norm)
            .trim_end_matches('\n')
            .to_string()
    } else {
        strip_header_directives_only(&order_document(&wrapped, mode))
    };
    let changed = slice_norm.trim() != formatted.trim();
    ScopedFormatResult {
        text: formatted,
        changed,
        preserve_lines,
        has_convert_drafts,
    }
}

fn strip_leaf_header_prefix(source: &str) -> String {
    let mut byte_offset = 0usize;
    for raw_line in source.split('\n') {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        if line.starts_with('@')
            || crate::parser::draft_fence_open_col0(line).is_some()
            || line.starts_with("chain ")
            || line.starts_with("rule ")
        {
            return source[byte_offset..].replace("\r\n", "\n").trim_end().to_string();
        }
        byte_offset += raw_line.len() + 1;
    }
    String::new()
}

fn count_top_level_blocks(text: &str) -> usize {
    let mut count = 0usize;
    let mut at_line_start = true;
    for b in text.bytes() {
        if at_line_start && b == b'@' {
            count += 1;
            at_line_start = false;
        } else if b == b'\n' {
            at_line_start = true;
        } else if at_line_start && b != b'\r' {
            at_line_start = false;
        }
    }
    count
}

/// Composes the active Raw `.leaf` view across 1..N active `.leaf` files (solo or ephemeral
/// merged view). For scoped views (`chapter` / `book` / `query`), extracts each file's slice
/// first before invoking `combine_documents_to_source`, keeping 40+ MB commentaries instant
/// while preserving each file's author blame (`by source:...`).
pub fn compose_active_raw_script_with_corpus(
    files: &[LeafSourceFile],
    scope_kind: &str,
    scope_ref: &str,
    active_tr: &str,
    order_mode: OrderMode,
    corpus: Option<&CorpusIndex>,
) -> ScopedScriptSlice {
    if files.is_empty() {
        return ScopedScriptSlice {
            text: String::new(),
            line_map: Vec::new(),
            block_count: 0,
        };
    }
    let is_all = scope_kind.is_empty() || scope_kind == "all";
    if files.len() == 1 {
        let only = &files[0];
        if is_all {
            return ScopedScriptSlice {
                block_count: count_top_level_blocks(&only.source),
                text: only.source.clone(),
                line_map: Vec::new(),
            };
        }
        return extract_scoped_script_with_corpus(
            &only.source,
            scope_kind,
            scope_ref,
            active_tr,
            corpus,
        );
    }

    let opts = CombineOptions {
        dedupe: true,
        order: order_mode,
        ..CombineOptions::default()
    };

    if is_all {
        let combined = combine_documents_to_source(files, &opts).source;
        return ScopedScriptSlice {
            block_count: count_top_level_blocks(&combined),
            text: combined,
            line_map: Vec::new(),
        };
    }

    let mut scoped_files = Vec::new();
    for f in files {
        let slice = extract_scoped_script_with_corpus(
            &f.source,
            scope_kind,
            scope_ref,
            active_tr,
            corpus,
        );
        if slice.text.trim().is_empty() {
            continue;
        }
        let hdr = leaf_header_prefix(&f.source);
        let doc_src = if hdr.is_empty() {
            format!("{}\n", slice.text)
        } else {
            format!("{hdr}\n\n{}\n", slice.text)
        };
        scoped_files.push(LeafSourceFile {
            name: f.name.clone(),
            source: doc_src,
        });
    }
    if scoped_files.is_empty() {
        return ScopedScriptSlice {
            text: String::new(),
            line_map: Vec::new(),
            block_count: 0,
        };
    }
    let combined = combine_documents_to_source(&scoped_files, &opts).source;
    let body = strip_leaf_header_prefix(&combined);
    ScopedScriptSlice {
        block_count: count_top_level_blocks(&body),
        text: body,
        line_map: Vec::new(),
    }
}

// ---------------------------------------------------------------------------
// Indexed Large `.leaf` Layer Store (O(1) chapter/book slicing across WASM & C-FFI)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct IndexedAnchorBlock {
    byte_start: usize,
    byte_end: usize,
    start_line: usize,
    end_line: usize,
}

#[derive(Debug, Clone)]
pub struct LeafSpanIndex {
    source: String,
    has_cr: bool,
    header: String,
    first_chapter: Option<String>,
    total_blocks: usize,
    blocks: Vec<IndexedAnchorBlock>,
    books_present: BTreeSet<String>,
    book_index: BTreeMap<String, Vec<usize>>,
    book_intro_index: BTreeMap<String, Vec<usize>>,
    chapter_index: BTreeMap<(String, u16), Vec<usize>>,
    extra_spans: Vec<(usize, usize)>,
}

fn parse_anchor_book_chapters(raw_anchor: &str) -> Option<(String, Option<(u16, u16)>)> {
    let trimmed = raw_anchor.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Fast path for canonical `@BOOK.CH(.V(-V)?)` without cross-chapter dashes (99.9% of generated packs)
    if let Some((book_tok, rest)) = trimmed.split_once('.') {
        if let Some(canon_book) = fast_canonical_book_code(book_tok) {
            let digits_end = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
            if digits_end > 0 {
                let tail = &rest[digits_end..];
                let is_chapter_range = tail.starts_with('-');
                let has_cross_chapter_dash = tail.contains('-') && tail.split_once('-').is_some_and(|(_, rhs)| rhs.contains('.'));
                if !is_chapter_range && !has_cross_chapter_dash {
                    if let Ok(ch) = rest[..digits_end].parse::<u16>() {
                        if ch > 0 {
                            return Some((canon_book.to_string(), Some((ch, ch))));
                        }
                    }
                }
            }
        }
    } else if let Some(canon_book) = fast_canonical_book_code(trimmed) {
        return Some((canon_book.to_string(), None));
    }
    // Fallback for aliases, book ranges, and cross-chapter spans
    let parsed = parse_ref(trimmed)?;
    let ch_range = parsed.chapter.map(|c| {
        let start = c as u16;
        let end = parsed.end_chapter.unwrap_or(c).max(c).min(c + 150) as u16;
        (start, end)
    });
    Some((parsed.book, ch_range))
}

impl LeafSpanIndex {
    pub fn build(source: String) -> Self {
        let header = leaf_header_prefix(&source);
        let bytes = source.as_bytes();
        let has_cr = bytes.contains(&b'\r');
        let mut line_spans: Vec<(usize, usize)> = Vec::with_capacity((bytes.len() / 64).max(16));
        let mut lstart = 0usize;
        for (p, &b) in bytes.iter().enumerate() {
            if b == b'\n' {
                let lend = if p > lstart && bytes[p - 1] == b'\r' { p - 1 } else { p };
                line_spans.push((lstart, lend));
                lstart = p + 1;
            }
        }
        let lend = if bytes.len() > lstart && bytes[bytes.len() - 1] == b'\r' {
            bytes.len() - 1
        } else {
            bytes.len()
        };
        line_spans.push((lstart, lend));

        let line_at = |idx: usize| -> &str {
            let (s, e) = line_spans[idx];
            &source[s..e]
        };

        let mut i = 0usize;
        while i < line_spans.len() && !is_block_start(line_at(i)) {
            i += 1;
        }
        if i < line_spans.len() && is_block_start(line_at(i)) {
            while i > 0 && line_at(i - 1).starts_with('#') {
                i -= 1;
            }
        }

        let mut blocks: Vec<IndexedAnchorBlock> = Vec::new();
        let mut books_present: BTreeSet<String> = BTreeSet::new();
        let mut book_index: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        let mut book_intro_index: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        let mut chapter_index: BTreeMap<(String, u16), Vec<usize>> = BTreeMap::new();
        let mut extra_spans: Vec<(usize, usize)> = Vec::new();
        let mut first_chapter: Option<String> = None;

        while i < line_spans.len() {
            let cur = line_at(i);
            if cur.trim().is_empty() {
                i += 1;
                continue;
            }
            let start = i;
            let mut anchor_idx: Option<usize> = None;
            let mut is_chain_or_rule = false;

            if cur.starts_with('@') {
                anchor_idx = Some(i);
            } else if cur.starts_with('#') {
                let mut c = i;
                while c < line_spans.len() && line_at(c).starts_with('#') {
                    c += 1;
                }
                if c < line_spans.len() && line_at(c).starts_with('@') {
                    anchor_idx = Some(c);
                } else if c < line_spans.len()
                    && (line_at(c).starts_with("chain ") || line_at(c).starts_with("rule "))
                {
                    is_chain_or_rule = true;
                }
            } else if cur.starts_with("chain ") || cur.starts_with("rule ") {
                is_chain_or_rule = true;
            }

            i = anchor_idx.unwrap_or(start) + 1;
            while i < line_spans.len() {
                let ln = line_at(i);
                let b0 = ln.as_bytes().first().copied();
                if let Some(b) = b0 {
                    if b != b' ' && b != b'\t' && !ln.trim().is_empty() {
                        let is_top_bullet = anchor_idx.is_some()
                            && b == b'-'
                            && ln
                                .strip_prefix('-')
                                .is_some_and(|r| (r.starts_with(' ') || r.starts_with('\t')) && !r.trim().is_empty());
                        if !is_top_bullet {
                            break;
                        }
                    }
                }
                i += 1;
            }
            let mut end = i;
            while end > start && line_at(end - 1).trim().is_empty() {
                end -= 1;
            }
            if end <= start {
                continue;
            }
            let byte_start = line_spans[start].0;
            let byte_end = line_spans[end - 1].1;

            if let Some(a_idx) = anchor_idx {
                let after_at = &line_at(a_idx)[1..];
                let raw_anchor = after_at.split(" #").next().unwrap_or(after_at).trim();
                let block_idx = blocks.len();
                blocks.push(IndexedAnchorBlock {
                    byte_start,
                    byte_end,
                    start_line: start,
                    end_line: end,
                });
                if let Some((book, ch_opt)) = parse_anchor_book_chapters(raw_anchor) {
                    books_present.insert(book.clone());
                    book_index.entry(book.clone()).or_default().push(block_idx);
                    if let Some((ch_s, ch_e)) = ch_opt {
                        if first_chapter.is_none() {
                            first_chapter = Some(format!("{book}.{ch_s}"));
                        }
                        for c in ch_s..=ch_e {
                            chapter_index.entry((book.clone(), c)).or_default().push(block_idx);
                        }
                    } else {
                        book_intro_index.entry(book).or_default().push(block_idx);
                    }
                }
            } else if is_chain_or_rule {
                extra_spans.push((byte_start, byte_end));
            }
        }

        let total_blocks = blocks.len();
        Self {
            source,
            has_cr,
            header,
            first_chapter,
            total_blocks,
            blocks,
            books_present,
            book_index,
            book_intro_index,
            chapter_index,
            extra_spans,
        }
    }

    pub fn block_count(&self) -> usize {
        self.total_blocks
    }

    pub fn first_chapter_for(&self, current_book: &str) -> String {
        let target_book = current_book.trim().to_ascii_uppercase();
        if !target_book.is_empty() && self.books_present.contains(&target_book) {
            return String::new();
        }
        self.first_chapter.clone().unwrap_or_default()
    }

    pub fn scope_index_json(&self) -> String {
        let mut out = String::with_capacity(self.books_present.len() * 48 + 64);
        out.push_str("{\"totalBlocks\":");
        push_json_usize(&mut out, self.total_blocks);
        out.push_str(",\"extraCount\":");
        push_json_usize(&mut out, self.extra_spans.len());
        out.push_str(",\"books\":[");
        let mut emitted_books = 0usize;
        let mut seen: HashSet<&str> = HashSet::with_capacity(self.books_present.len());
        let push_book = |out: &mut String, code: &str, emitted: &mut usize| {
            let blocks = self.book_index.get(code).map_or(0, Vec::len);
            if *emitted > 0 {
                out.push(',');
            }
            *emitted += 1;
            out.push_str("{\"code\":");
            push_json_escaped(out, code);
            out.push_str(",\"blocks\":");
            push_json_usize(out, blocks);
            out.push_str(",\"chapters\":[");
            let mut first_ch = true;
            let key_start = (code.to_string(), 0u16);
            let key_end = (code.to_string(), u16::MAX);
            for ((b, ch), _) in self.chapter_index.range(key_start..=key_end) {
                if b == code {
                    if !first_ch {
                        out.push(',');
                    }
                    first_ch = false;
                    push_json_usize(out, *ch as usize);
                }
            }
            out.push_str("]}");
        };
        for book in BOOKS {
            if self.books_present.contains(book.code) {
                seen.insert(book.code);
                push_book(&mut out, book.code, &mut emitted_books);
            }
        }
        for code in &self.books_present {
            if !seen.contains(code.as_str()) {
                push_book(&mut out, code, &mut emitted_books);
            }
        }
        out.push_str("]}");
        out
    }

    fn push_span(&self, out: &mut String, byte_start: usize, byte_end: usize) {
        let slice = &self.source[byte_start..byte_end];
        if !self.has_cr {
            out.push_str(slice);
        } else {
            for part in slice.split('\r') {
                out.push_str(part);
            }
        }
    }

    fn block_raw_anchor<'a>(source: &'a str, blk: &IndexedAnchorBlock) -> Option<&'a str> {
        let slice = &source[blk.byte_start..blk.byte_end];
        for raw_line in slice.split('\n') {
            let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
            if let Some(after_at) = line.strip_prefix('@') {
                return Some(after_at.split(" #").next().unwrap_or(after_at).trim());
            }
        }
        None
    }

    pub fn extract_scoped(
        &self,
        scope_kind: &str,
        scope_ref: &str,
        include_header: bool,
        include_chains_and_rules: bool,
    ) -> ScopedScriptSlice {
        let is_ref = scope_kind.eq_ignore_ascii_case("ref");
        let mut matched_ids: Vec<usize> = Vec::new();
        if scope_kind.eq_ignore_ascii_case("chapters") {
            let mut seen_books: Vec<String> = Vec::new();
            for tok in scope_ref.split(',') {
                let t = tok.trim();
                if t.is_empty() {
                    continue;
                }
                if let Some((book, ch_opt)) = parse_anchor_book_chapters(t) {
                    if let Some((ch_s, _)) = ch_opt {
                        if let Some(ids) = self.chapter_index.get(&(book.clone(), ch_s)) {
                            matched_ids.extend_from_slice(ids);
                        }
                    }
                    if !seen_books.contains(&book) {
                        seen_books.push(book.clone());
                        if let Some(intros) = self.book_intro_index.get(&book) {
                            matched_ids.extend_from_slice(intros);
                        }
                    }
                }
            }
        } else if scope_kind.eq_ignore_ascii_case("book") {
            let target_book = scope_ref
                .trim()
                .split('.')
                .next()
                .and_then(fast_canonical_book_code)
                .map(str::to_string)
                .or_else(|| parse_ref(scope_ref).map(|p| p.book));
            if let Some(book) = target_book {
                if let Some(ids) = self.book_index.get(&book) {
                    matched_ids.extend_from_slice(ids);
                }
            }
        } else if is_ref {
            if let Some(target) = parse_ref(scope_ref) {
                let mut candidates: Vec<usize> = Vec::new();
                if let Some(ch_s) = target.chapter {
                    let ch_e = target.end_chapter.unwrap_or(ch_s).max(ch_s).min(ch_s + 150);
                    for c in ch_s..=ch_e {
                        if let Some(ids) = self.chapter_index.get(&(target.book.clone(), c)) {
                            candidates.extend_from_slice(ids);
                        }
                    }
                } else if let Some(ids) = self.book_intro_index.get(&target.book) {
                    candidates.extend_from_slice(ids);
                }
                candidates.sort_unstable();
                candidates.dedup();
                for id in candidates {
                    if let Some(raw_anchor) = Self::block_raw_anchor(&self.source, &self.blocks[id]) {
                        if anchor_matches_parsed_ref(raw_anchor, &target) {
                            matched_ids.push(id);
                        }
                    }
                }
            }
        } else if let Some((book, Some((ch_s, _)))) = parse_anchor_book_chapters(scope_ref) {
            if let Some(ids) = self.chapter_index.get(&(book, ch_s)) {
                matched_ids.extend_from_slice(ids);
            }
        }

        matched_ids.sort_unstable();
        matched_ids.dedup();

        let include_extras = !is_ref && include_chains_and_rules && !self.extra_spans.is_empty();
        if matched_ids.is_empty() && !include_extras {
            return ScopedScriptSlice {
                text: String::new(),
                line_map: Vec::new(),
                block_count: 0,
            };
        }

        let est_bytes: usize = matched_ids
            .iter()
            .map(|&id| self.blocks[id].byte_end.saturating_sub(self.blocks[id].byte_start) + 2)
            .sum::<usize>()
            + if include_header { self.header.len() + 4 } else { 0 };
        let mut out = String::with_capacity(est_bytes);
        let mut line_map: Vec<Option<usize>> = Vec::new();

        if include_header && !self.header.is_empty() {
            out.push_str(&self.header);
            out.push_str("\n\n");
        }

        let mut emitted = 0usize;
        for &id in &matched_ids {
            let blk = &self.blocks[id];
            if emitted > 0 {
                out.push_str("\n\n");
                if !include_header {
                    line_map.push(None);
                }
            }
            self.push_span(&mut out, blk.byte_start, blk.byte_end);
            if !include_header {
                for ln in (blk.start_line + 1)..=blk.end_line {
                    line_map.push(Some(ln));
                }
            }
            emitted += 1;
        }
        if include_extras {
            for &(bs, be) in &self.extra_spans {
                if emitted > 0 {
                    out.push_str("\n\n");
                }
                self.push_span(&mut out, bs, be);
                emitted += 1;
            }
        }
        if include_header && !out.ends_with('\n') {
            out.push('\n');
        }

        ScopedScriptSlice {
            text: out,
            line_map,
            block_count: matched_ids.len(),
        }
    }
}

const MAX_CACHED_LAYERS: usize = 4;

#[derive(Default)]
pub struct LayerIndexStore {
    entries: Vec<(String, LeafSpanIndex)>,
}

impl LayerIndexStore {
    pub fn register_raw(&mut self, raw: &str) -> bool {
        let Some((key, source)) = raw.split_once('\n') else {
            return false;
        };
        let key = key.trim();
        if key.is_empty() {
            return false;
        }
        if let Some(pos) = self.entries.iter().position(|(k, _)| k == key) {
            if pos + 1 < self.entries.len() {
                let entry = self.entries.remove(pos);
                self.entries.push(entry);
            }
            return true;
        }
        if self.entries.len() >= MAX_CACHED_LAYERS {
            self.entries.remove(0);
        }
        self.entries.push((key.to_string(), LeafSpanIndex::build(source.to_string())));
        true
    }

    pub fn get(&self, key: &str) -> Option<&LeafSpanIndex> {
        self.entries.iter().rev().find(|(k, _)| k == key).map(|(_, idx)| idx)
    }

    pub fn query_json(&self, req_json: &str, corpus: Option<&CorpusIndex>) -> String {
        let Ok(val) = parse_json(req_json) else {
            return String::new();
        };
        let op = val.get("op").and_then(JsonVal::as_str).unwrap_or("");
        match op {
            "hasLayer" => {
                let key = val.get("layerKey").and_then(JsonVal::as_str).unwrap_or("");
                if self.get(key).is_some() {
                    "1".to_string()
                } else {
                    String::new()
                }
            }
            "blockCount" => {
                let key = val.get("layerKey").and_then(JsonVal::as_str).unwrap_or("");
                let count = self.get(key).map(LeafSpanIndex::block_count).unwrap_or(0);
                let mut out = String::new();
                push_json_usize(&mut out, count);
                out
            }
            "firstChapter" => {
                let key = val.get("layerKey").and_then(JsonVal::as_str).unwrap_or("");
                let current_book = val.get("currentBook").and_then(JsonVal::as_str).unwrap_or("");
                self.get(key)
                    .map(|idx| idx.first_chapter_for(current_book))
                    .unwrap_or_default()
            }
            "scopeIndex" => {
                let key = val.get("layerKey").and_then(JsonVal::as_str).unwrap_or("");
                self.get(key)
                    .map(LeafSpanIndex::scope_index_json)
                    .unwrap_or_else(|| r#"{"totalBlocks":0,"extraCount":0,"books":[]}"#.to_string())
            }
            "atlas" => {
                let key = val.get("layerKey").and_then(JsonVal::as_str).unwrap_or("");
                let max_passages = val
                    .get("maxPassages")
                    .and_then(JsonVal::as_i64)
                    .map(|n| n.max(0) as usize)
                    .unwrap_or(crate::atlas::DEFAULT_ATLAS_MAX_PASSAGES);
                self.get(key)
                    .map(|idx| crate::atlas::build_leaf_atlas_json(&idx.source, max_passages))
                    .unwrap_or_else(|| crate::atlas::build_leaf_atlas_json("", max_passages))
            }
            "extractScoped" => {
                let key = val.get("layerKey").and_then(JsonVal::as_str).unwrap_or("");
                let Some(idx) = self.get(key) else {
                    return ScopedScriptSlice {
                        text: String::new(),
                        line_map: Vec::new(),
                        block_count: 0,
                    }
                    .to_json();
                };
                let scope_kind = val.get("scopeKind").and_then(JsonVal::as_str).unwrap_or("chapter");
                let scope_ref = val.get("scopeRef").and_then(JsonVal::as_str).unwrap_or("");
                let include_header = val.get("includeHeader").and_then(JsonVal::as_bool).unwrap_or(false);
                let include_chains = val.get("includeChainsAndRules").and_then(JsonVal::as_bool).unwrap_or(false);
                idx.extract_scoped(scope_kind, scope_ref, include_header, include_chains).to_json()
            }
            "composeActiveRaw" => {
                let scope_kind = val.get("scopeKind").and_then(JsonVal::as_str).unwrap_or("all");
                let scope_ref = val.get("scopeRef").and_then(JsonVal::as_str).unwrap_or("");
                let active_tr = val.get("activeTranslation").and_then(JsonVal::as_str).unwrap_or("BSB");
                let order_mode = match val.get("order").and_then(JsonVal::as_str) {
                    Some("canonical") => OrderMode::Canonical,
                    Some("chronological") => OrderMode::Chronological,
                    _ => OrderMode::Recent,
                };
                let is_all = scope_kind.is_empty() || scope_kind == "all";
                let is_query = scope_kind.eq_ignore_ascii_case("query");
                let Some(arr) = val.get("files").and_then(JsonVal::as_arr) else {
                    return ScopedScriptSlice {
                        text: String::new(),
                        line_map: Vec::new(),
                        block_count: 0,
                    }
                    .to_json();
                };
                if arr.len() == 1 && !is_all && !is_query {
                    let item = &arr[0];
                    if let Some(lk) = item.get("layerKey").and_then(JsonVal::as_str) {
                        if let Some(idx) = self.get(lk) {
                            return idx.extract_scoped(scope_kind, scope_ref, false, false).to_json();
                        }
                    }
                }
                if !is_all && !is_query {
                    let include_extras = !scope_kind.eq_ignore_ascii_case("ref");
                    let mut scoped_files: Vec<LeafSourceFile> = Vec::new();
                    for item in arr {
                        let name = item
                            .get("name")
                            .and_then(JsonVal::as_str)
                            .unwrap_or("study.leaf")
                            .to_string();
                        if let Some(lk) = item.get("layerKey").and_then(JsonVal::as_str) {
                            if let Some(idx) = self.get(lk) {
                                let slice = idx.extract_scoped(scope_kind, scope_ref, true, include_extras);
                                if !slice.text.trim().is_empty() {
                                    scoped_files.push(LeafSourceFile { name, source: slice.text });
                                }
                                continue;
                            }
                        }
                        let src = item.get("source").and_then(JsonVal::as_str).unwrap_or("");
                        let slice = extract_scoped_fast(src, scope_kind, scope_ref, true, include_extras);
                        if !slice.text.trim().is_empty() {
                            scoped_files.push(LeafSourceFile { name, source: slice.text });
                        }
                    }
                    if scoped_files.is_empty() {
                        return ScopedScriptSlice {
                            text: String::new(),
                            line_map: Vec::new(),
                            block_count: 0,
                        }
                        .to_json();
                    }
                    let opts = CombineOptions {
                        dedupe: true,
                        order: order_mode,
                        ..CombineOptions::default()
                    };
                    let combined = combine_documents_to_source(&scoped_files, &opts).source;
                    let body = strip_leaf_header_prefix(&combined);
                    return ScopedScriptSlice {
                        block_count: count_top_level_blocks(&body),
                        text: body,
                        line_map: Vec::new(),
                    }
                    .to_json();
                }

                // Fallback for `all` or `query` scope across multiple files
                let mut files: Vec<LeafSourceFile> = Vec::new();
                for item in arr {
                    let name = item
                        .get("name")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("study.leaf")
                        .to_string();
                    let src = if let Some(lk) = item.get("layerKey").and_then(JsonVal::as_str) {
                        self.get(lk).map(|idx| idx.source.clone()).unwrap_or_default()
                    } else {
                        item.get("source").and_then(JsonVal::as_str).unwrap_or("").to_string()
                    };
                    files.push(LeafSourceFile { name, source: src });
                }
                compose_active_raw_script_with_corpus(
                    &files,
                    scope_kind,
                    scope_ref,
                    active_tr,
                    order_mode,
                    corpus,
                )
                .to_json()
            }
            _ => String::new(),
        }
    }
}

pub fn splice_scoped_script(
    full_source: &str,
    scope_kind: &str,
    scope_ref: &str,
    edited_text: &str,
) -> String {
    splice_scoped_script_with_corpus(full_source, scope_kind, scope_ref, edited_text, "BSB", None)
}

pub fn splice_scoped_script_with_corpus(
    full_source: &str,
    scope_kind: &str,
    scope_ref: &str,
    edited_text: &str,
    active_tr: &str,
    corpus: Option<&CorpusIndex>,
) -> String {
    let lines = split_lines_owned(full_source);
    let segments =
        partition_segments_for_scope(full_source, &lines, scope_kind, scope_ref, active_tr, corpus);
    let seg_text = |seg: &TopLevelSegment| lines[seg.start_line..seg.end_line].join("\n");

    let (before, after): (Vec<&TopLevelSegment>, Vec<&TopLevelSegment>) =
        if let Some(first_match) = segments.iter().position(|s| s.matches_scope) {
            (
                segments[..first_match]
                    .iter()
                    .filter(|s| !s.matches_scope)
                    .collect(),
                segments[first_match..]
                    .iter()
                    .filter(|s| !s.matches_scope)
                    .collect(),
            )
        } else {
            let doc = parse_document(full_source);
            let last_valid = last_valid_artifact_end_line(&doc).unwrap_or(0);
            let last_anchor = segments
                .iter()
                .rposition(|s| s.kind == SegmentKind::Anchor && s.start_line < last_valid);
            let insert_idx = if let Some(idx) = last_anchor {
                idx + 1
            } else if segments.first().is_some_and(|s| s.kind == SegmentKind::Header) {
                1
            } else {
                0
            };
            (
                segments[..insert_idx].iter().collect(),
                segments[insert_idx..].iter().collect(),
            )
        };

    let edited_norm = edited_text.replace("\r\n", "\n");
    let edited_trimmed = edited_norm.trim();
    let mut parts = Vec::new();
    for s in before {
        parts.push(seg_text(s));
    }
    if !edited_trimmed.is_empty() {
        parts.push(edited_trimmed.to_string());
    }
    for s in after {
        parts.push(seg_text(s));
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!("{}\n", parts.join("\n\n"))
    }
}

// ---------------------------------------------------------------------------
// Passage Touch History & Chain Hops
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct TouchEvent {
    pub date: String,
    pub kind: String,
    pub plan: Option<String>,
}

pub fn passage_touch_history(doc: &ParsedDocument, ref_str: &str) -> Vec<TouchEvent> {
    let target_verses: HashSet<String> = expand_ref_to_verses(ref_str).into_iter().collect();
    let mut touches = Vec::new();
    let mut seen = HashSet::new();

    let matches_ref = |a_ref: &str| {
        if a_ref == ref_str {
            return true;
        }
        expand_ref_to_verses(a_ref)
            .iter()
            .any(|v| target_verses.contains(v))
    };

    for a in &doc.artifacts {
        let a_ref = match a {
            Artifact::Xref { from, .. } => from.as_str(),
            Artifact::Mark { ref_str, .. }
            | Artifact::Note { ref_str, .. }
            | Artifact::Read { ref_str, .. } => ref_str.as_str(),
        };
        if !matches_ref(a_ref) {
            continue;
        }
        match a {
            Artifact::Read { date, plan, blame, .. } => {
                if blame.status != "verified" {
                    continue;
                }
                let key = format!("read:{date}:{}", plan.as_deref().unwrap_or(""));
                if seen.insert(key) {
                    touches.push(TouchEvent {
                        date: date.clone(),
                        kind: "read".to_string(),
                        plan: plan.clone(),
                    });
                }
            }
            Artifact::Mark { blame, .. }
            | Artifact::Note { blame, .. }
            | Artifact::Xref { blame, .. } => {
                let kind_str = match a {
                    Artifact::Mark { .. } => "mark",
                    Artifact::Note { .. } => "note",
                    Artifact::Xref { .. } => "xref",
                    Artifact::Read { .. } => "read",
                };
                if let Some(ref vd) = blame.verified_date {
                    let key = format!("verified:{vd}");
                    if seen.insert(key) {
                        touches.push(TouchEvent {
                            date: vd.clone(),
                            kind: "verified".to_string(),
                            plan: None,
                        });
                    }
                }
                if blame.actor_kind == ActorKind::Human && blame.status == "verified" {
                    if let Some(ref d) = blame.date {
                        let key = format!("{kind_str}:{d}");
                        if seen.insert(key) {
                            touches.push(TouchEvent {
                                date: d.clone(),
                                kind: kind_str.to_string(),
                                plan: None,
                            });
                        }
                    }
                }
            }
        }
    }

    touches.sort_by(|a, b| b.date.cmp(&a.date));
    touches
}

pub fn touch_history_to_json(events: &[TouchEvent]) -> String {
    let mut out = String::with_capacity(events.len() * 64 + 8);
    out.push('[');
    for (i, ev) in events.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"date\":");
        push_json_escaped(&mut out, &ev.date);
        out.push_str(",\"kind\":");
        push_json_escaped(&mut out, &ev.kind);
        if let Some(ref p) = ev.plan {
            out.push_str(",\"plan\":");
            push_json_escaped(&mut out, p);
        } else {
            out.push_str(",\"plan\":null");
        }
        out.push('}');
    }
    out.push(']');
    out
}

#[derive(Debug, Clone)]
pub struct ChainHop {
    pub name: String,
    pub prev: Option<String>,
    pub next: Option<String>,
}

pub fn chains_containing_verse(doc: &ParsedDocument, verse_ref: &str) -> Vec<ChainHop> {
    let mut out = Vec::new();
    for c in &doc.chains {
        if let Some(idx) = c
            .refs
            .iter()
            .position(|r| expand_ref_to_verses(r).iter().any(|v| v == verse_ref))
        {
            out.push(ChainHop {
                name: c.name.clone(),
                prev: if idx > 0 {
                    Some(c.refs[idx - 1].clone())
                } else {
                    None
                },
                next: if idx + 1 < c.refs.len() {
                    Some(c.refs[idx + 1].clone())
                } else {
                    None
                },
            });
        }
    }
    out
}

pub fn chain_hops_to_json(hops: &[ChainHop]) -> String {
    let mut out = String::with_capacity(hops.len() * 80 + 8);
    out.push('[');
    for (i, h) in hops.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"name\":");
        push_json_escaped(&mut out, &h.name);
        out.push_str(",\"prev\":");
        push_json_opt_str(&mut out, h.prev.as_deref());
        out.push_str(",\"next\":");
        push_json_opt_str(&mut out, h.next.as_deref());
        out.push('}');
    }
    out.push(']');
    out
}

fn normalize_batch_tags(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for piece in raw.split(|c: char| c.is_whitespace() || c == ',') {
        if let Some(tag) = crate::workspace::normalize_tag(piece) {
            if seen.insert(tag.clone()) {
                out.push(tag);
            }
        }
    }
    out
}

fn is_taggable_stmt_line(trimmed: &str) -> bool {
    trimmed.eq_ignore_ascii_case("note:")
        || (trimmed.len() >= 6
            && trimmed.is_char_boundary(5)
            && trimmed[..5].eq_ignore_ascii_case("note:")
            && trimmed.as_bytes()[5].is_ascii_whitespace())
        || (trimmed.len() >= 5
            && trimmed.is_char_boundary(4)
            && trimmed[..4].eq_ignore_ascii_case("note")
            && trimmed.as_bytes()[4].is_ascii_whitespace())
        || (trimmed.len() >= 5
            && trimmed.is_char_boundary(4)
            && trimmed[..4].eq_ignore_ascii_case("mark")
            && trimmed.as_bytes()[4].is_ascii_whitespace())
        || (trimmed.len() >= 5
            && trimmed.is_char_boundary(4)
            && trimmed[..4].eq_ignore_ascii_case("read")
            && trimmed.as_bytes()[4].is_ascii_whitespace())
}

fn is_dateable_stmt_line(trimmed: &str) -> bool {
    is_taggable_stmt_line(trimmed)
        || (trimmed.len() >= 5
            && trimmed.is_char_boundary(4)
            && trimmed[..4].eq_ignore_ascii_case("xref")
            && trimmed.as_bytes()[4].is_ascii_whitespace())
}

/// Splits a taggable statement body (already stripped of trailing `[...]`) into `(prefix, existing_tags)`
/// without touching any quoted string payload.
fn split_stmt_prefix_and_tags(body: &str) -> (&str, Vec<&str>) {
    let trimmed = body.trim();
    if trimmed.eq_ignore_ascii_case("note:") {
        return (trimmed, Vec::new());
    }
    if trimmed.len() >= 6
        && trimmed.is_char_boundary(5)
        && trimmed[..5].eq_ignore_ascii_case("note:")
        && trimmed.as_bytes()[5].is_ascii_whitespace()
    {
        let tail = trimmed[5..].trim();
        let tags: Vec<&str> = tail
            .split_whitespace()
            .filter(|t| t.starts_with('#') && t.len() >= 2)
            .collect();
        return (&trimmed[..5], tags);
    }
    // For `mark <style> ["quote"] [#tags]` or legacy `note "..." [#tags]`:
    // peel trailing `#tag` tokens from the right outside quotes.
    let bytes = trimmed.as_bytes();
    let mut in_quote = false;
    let mut last_quote_end = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\\' && in_quote {
            i += 2;
            continue;
        }
        if bytes[i] == b'"' {
            in_quote = !in_quote;
            if !in_quote {
                last_quote_end = i + 1;
            }
        }
        i += 1;
    }
    let mut split_at = trimmed.len();
    let mut rev_tags: Vec<&str> = Vec::new();
    while split_at > last_quote_end {
        let slice = trimmed[..split_at].trim_end();
        if slice.len() <= last_quote_end {
            break;
        }
        let tok_start = slice
            .rfind(|c: char| c.is_ascii_whitespace())
            .map(|p| p + 1)
            .unwrap_or(0);
        if tok_start < last_quote_end {
            break;
        }
        let tok = &slice[tok_start..];
        if tok.starts_with('#') && tok.len() >= 2 {
            rev_tags.push(tok);
            split_at = tok_start;
        } else {
            break;
        }
    }
    rev_tags.reverse();
    (trimmed[..split_at].trim_end(), rev_tags)
}

/// Applies a `.leaf` semantic batch operation across a set of 1-based line numbers
/// (e.g. from Web multi-cursor selections).
///
/// Supported actions:
/// - `"addTag"`: adds normalized `#tag`(s) to targeted `note:` / `note "..."` / `mark` lines
///   (resolving note prose lines to their `note:` header and `@REF` lines to all taggable lines in block).
/// - `"removeTag"`: removes `#tag`(s) case-insensitively from targeted lines.
/// - `"addMark"`: applies `mark <style>` (with optional `#tags`) to each owning `@REF` block.
/// - `"addXref"`: appends `xref -> <targetRef>` to each owning `@REF` block (skipping self-links).
/// - `"stampDate"`: stamps `[date YYYY-MM-DD]` onto targeted statements (and note headers / block statements).
pub fn batch_apply_lines(
    source: &str,
    lines_1based: &[usize],
    action: &str,
    value: &str,
    actor: &str,
    date: Option<&str>,
) -> String {
    if lines_1based.is_empty() || source.is_empty() {
        return source.to_string();
    }
    let mut lines = split_lines_owned(source);
    let n = lines.len();

    // Linear scan to map each line to its enclosing `@REF` block and enclosing `note:` header.
    let mut owner_at_line: Vec<Option<usize>> = vec![None; n];
    let mut owner_at_ref: Vec<Option<String>> = vec![None; n];
    let mut owner_note_header: Vec<Option<usize>> = vec![None; n];
    let mut block_taggable: Vec<Vec<usize>> = vec![Vec::new(); n];
    let mut block_dateable: Vec<Vec<usize>> = vec![Vec::new(); n];

    let mut cur_at_idx: Option<usize> = None;
    let mut cur_at_canon: Option<String> = None;
    let mut cur_note: Option<(usize, usize)> = None;

    for i in 0..n {
        let raw = &lines[i];
        let trimmed = raw.trim();
        let indent = raw.len() - raw.trim_start().len();

        if trimmed.is_empty() {
            if let Some((_, note_indent)) = cur_note {
                let mut next_indent = 0usize;
                for later in &lines[i + 1..] {
                    if !later.trim().is_empty() {
                        next_indent = later.len() - later.trim_start().len();
                        break;
                    }
                }
                if next_indent > note_indent {
                    owner_at_line[i] = cur_at_idx;
                    owner_at_ref[i] = cur_at_canon.clone();
                    owner_note_header[i] = cur_note.map(|(h, _)| h);
                    continue;
                }
                cur_note = None;
            }
            continue;
        }

        if let Some((hdr_idx, note_indent)) = cur_note {
            if indent > note_indent {
                owner_at_line[i] = cur_at_idx;
                owner_at_ref[i] = cur_at_canon.clone();
                owner_note_header[i] = Some(hdr_idx);
                continue;
            }
            cur_note = None;
        }

        if indent == 0 {
            if let Some(raw_ref) = trimmed.strip_prefix('@') {
                let canon = parse_ref(raw_ref)
                    .map(|p| p.canonical)
                    .unwrap_or_else(|| raw_ref.trim().to_string());
                cur_at_idx = Some(i);
                cur_at_canon = Some(canon.clone());
                owner_at_line[i] = Some(i);
                owner_at_ref[i] = Some(canon);
            } else if !trimmed.starts_with('#') {
                cur_at_idx = None;
                cur_at_canon = None;
            }
            continue;
        }

        if let Some(at_idx) = cur_at_idx {
            owner_at_line[i] = Some(at_idx);
            owner_at_ref[i] = cur_at_canon.clone();
            if is_taggable_stmt_line(trimmed) {
                block_taggable[at_idx].push(i);
            }
            if is_dateable_stmt_line(trimmed) {
                block_dateable[at_idx].push(i);
            }
            if trimmed.eq_ignore_ascii_case("note:")
                || (trimmed.len() >= 6
                    && trimmed.is_char_boundary(5)
                    && trimmed[..5].eq_ignore_ascii_case("note:")
                    && trimmed.as_bytes()[5].is_ascii_whitespace())
            {
                cur_note = Some((i, indent));
            }
        }
    }

    match action {
        "addTag" | "removeTag" => {
            let wanted = normalize_batch_tags(value);
            if wanted.is_empty() {
                return source.to_string();
            }
            let mut targets = BTreeSet::new();
            for &ln in lines_1based {
                if ln == 0 || ln > n {
                    continue;
                }
                let idx = ln - 1;
                let trimmed = lines[idx].trim();
                if owner_at_line[idx].is_none() {
                    continue;
                }
                if let Some(hdr) = owner_note_header[idx] {
                    targets.insert(hdr);
                } else if is_taggable_stmt_line(trimmed) {
                    targets.insert(idx);
                } else if trimmed.starts_with('@') {
                    for &stmt_idx in &block_taggable[idx] {
                        targets.insert(stmt_idx);
                    }
                }
            }
            if targets.is_empty() {
                return source.to_string();
            }
            let mut lines_to_delete: Vec<usize> = Vec::new();
            for idx in targets {
                let raw_line = lines[idx].clone();
                let (indent, body, meta, comment_suffix) = split_statement_parts(&raw_line);
                let (prefix, existing_tags) = split_stmt_prefix_and_tags(&body);
                let mut next_tags: Vec<String> =
                    existing_tags.iter().map(|s| (*s).to_string()).collect();

                if action == "addTag" {
                    for t in &wanted {
                        if !next_tags.iter().any(|e| e.eq_ignore_ascii_case(t)) {
                            next_tags.push(t.clone());
                        }
                    }
                } else {
                    next_tags.retain(|e| !wanted.iter().any(|w| e.eq_ignore_ascii_case(w)));
                    if prefix.eq_ignore_ascii_case("mark") && next_tags.is_empty() {
                        lines_to_delete.push(idx + 1);
                        continue;
                    }
                }

                let mut rebuilt = String::with_capacity(raw_line.len() + 24);
                rebuilt.push_str(indent);
                rebuilt.push_str(prefix);
                for t in &next_tags {
                    rebuilt.push(' ');
                    rebuilt.push_str(t);
                }
                if !meta.is_empty() {
                    rebuilt.push(' ');
                    rebuilt.push_str(&meta);
                }
                if !comment_suffix.is_empty() {
                    rebuilt.push_str(&comment_suffix);
                }
                lines[idx] = rebuilt;
            }
            let mut out = lines.join("\n");
            for ln in lines_to_delete.into_iter().rev() {
                out = delete_lines(&out, ln, ln);
            }
            out
        }
        "addMark" => {
            let mut parts = value.split_whitespace();
            let raw_style = parts.next().unwrap_or("gold").to_ascii_lowercase();
            let style = match raw_style.as_str() {
                "gold" | "yellow" => "gold",
                "blue" => "blue",
                "pink" | "red" | "rose" => "pink",
                "green" | "sage" => "green",
                "underline" | "ul" => "underline",
                _ => return source.to_string(),
            };
            let extra_tags = normalize_batch_tags(&parts.collect::<Vec<_>>().join(" "));
            let mut refs: Vec<String> = Vec::new();
            let mut seen_refs = HashSet::new();
            for &ln in lines_1based {
                if ln == 0 || ln > n {
                    continue;
                }
                if let Some(ref r) = owner_at_ref[ln - 1] {
                    if seen_refs.insert(r.clone()) {
                        refs.push(r.clone());
                    }
                }
            }
            if refs.is_empty() {
                return source.to_string();
            }
            let mut cur = source.to_string();
            for r in refs {
                cur = apply_gui_mark_dated(&cur, &r, style, actor, date);
                if !extra_tags.is_empty() {
                    // Attach any optional tags onto the newly added/updated mark line inside `@r`
                    let cur_lines = split_lines_owned(&cur);
                    let header = format!("@{r}");
                    let mut target_mark_line = None;
                    for (i, l) in cur_lines.iter().enumerate() {
                        if l.trim() == header {
                            let mut j = i + 1;
                            while j < cur_lines.len() {
                                let t = cur_lines[j].trim();
                                if t.is_empty() || (!cur_lines[j].starts_with(' ') && !cur_lines[j].starts_with('\t')) {
                                    break;
                                }
                                if t.starts_with(&format!("mark {style}")) {
                                    target_mark_line = Some(j + 1);
                                }
                                j += 1;
                            }
                            break;
                        }
                    }
                    if let Some(ml) = target_mark_line {
                        cur = batch_apply_lines(
                            &cur,
                            &[ml],
                            "addTag",
                            &extra_tags.join(" "),
                            actor,
                            date,
                        );
                    }
                }
            }
            cur
        }
        "addXref" => {
            let Some(parsed_target) = parse_ref(value.trim()) else {
                return source.to_string();
            };
            let target_canon = parsed_target.canonical;
            let mut refs: Vec<String> = Vec::new();
            let mut seen_refs = HashSet::new();
            for &ln in lines_1based {
                if ln == 0 || ln > n {
                    continue;
                }
                if let Some(ref r) = owner_at_ref[ln - 1] {
                    if r != &target_canon && seen_refs.insert(r.clone()) {
                        refs.push(r.clone());
                    }
                }
            }
            if refs.is_empty() {
                return source.to_string();
            }
            let mut cur = source.to_string();
            for r in refs {
                cur = apply_gui_xref_dated(&cur, &r, &target_canon, actor, false, None, date);
            }
            cur
        }
        "stampDate" => {
            let clean_date = date.map(str::trim).unwrap_or(value.trim());
            if !is_valid_iso_date(clean_date) {
                return source.to_string();
            }
            let mut targets = BTreeSet::new();
            for &ln in lines_1based {
                if ln == 0 || ln > n {
                    continue;
                }
                let idx = ln - 1;
                match draft_fence_position(&lines, idx) {
                    DraftFencePos::Opening => {
                        targets.insert(idx + 1);
                        continue;
                    }
                    DraftFencePos::InsideOrClosing(open_idx) => {
                        targets.insert(open_idx + 1);
                        continue;
                    }
                    DraftFencePos::Outside => {}
                }
                let trimmed = lines[idx].trim();
                if owner_at_line[idx].is_none() {
                    continue;
                }
                if let Some(hdr) = owner_note_header[idx] {
                    targets.insert(hdr + 1);
                } else if is_dateable_stmt_line(trimmed) {
                    targets.insert(idx + 1);
                } else if trimmed.starts_with('@') {
                    for &stmt_idx in &block_dateable[idx] {
                        targets.insert(stmt_idx + 1);
                    }
                }
            }
            let mut cur = source.to_string();
            for ln_1 in targets {
                cur = stamp_statement_line_date(&cur, ln_1, clean_date);
            }
            cur
        }
        _ => source.to_string(),
    }
}

/// Line-preserving structured batch mutator for `.leaf` documents (`PATCH /v1/leaf` JSON ops,
/// `/api/me/mutate`, and offline `applyMutation({ op: "applyStructuredOps" })`).
///
/// Preserves all `#` comments, original `@REF` block ordering, `chain`/`rule` definitions,
/// and non-verified / `via` / `ai:*` / `source:*` / `tool:*` provenance without AST re-serialization.
#[derive(Debug, Clone)]
pub struct StructuredOpsResult {
    pub source: String,
    pub changed: bool,
    pub library_name: String,
    pub error: Option<String>,
}

impl StructuredOpsResult {
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.source.len() + 96);
        out.push_str("{\"source\":");
        push_json_escaped(&mut out, &self.source);
        out.push_str(",\"changed\":");
        out.push_str(if self.changed { "true" } else { "false" });
        out.push_str(",\"libraryName\":");
        push_json_escaped(&mut out, &self.library_name);
        out.push_str(",\"error\":");
        push_json_opt_str(&mut out, self.error.as_deref());
        out.push('}');
        out
    }
}

fn is_verified_human_blame(blame: &Blame) -> bool {
    blame.actor_kind == ActorKind::Human && blame.status != "proposed"
}

fn escape_leaf_quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\r' | '\n' => out.push(' '),
            _ => out.push(ch),
        }
    }
    out
}

fn route_color_to_leaf_style(raw: &str) -> (&'static str, Option<String>) {
    let c = raw.trim().to_ascii_lowercase();
    match c.as_str() {
        "yellow" | "gold" => ("gold", None),
        "blue" => ("blue", None),
        "green" => ("green", None),
        "pink" => ("pink", None),
        "purple" => ("purple", None),
        "orange" => ("orange", None),
        "underline" => ("underline", None),
        _ => {
            let bytes = c.as_bytes();
            if bytes.len() >= 3
                && bytes.len() <= 42
                && c.starts_with("c-")
                && bytes[2..]
                    .iter()
                    .all(|b| b.is_ascii_alphanumeric() || *b == b'_' || *b == b'-')
            {
                ("gold", Some(format!("#color-{c}")))
            } else {
                ("gold", None)
            }
        }
    }
}

fn collect_refs_from_op(op_val: &JsonVal) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    if let Some(arr) = op_val.get("refs").and_then(JsonVal::as_arr) {
        for item in arr {
            let Some(raw) = item.as_str() else {
                return Err("Every entry in 'refs' must be a string.".to_string());
            };
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Some(parsed) = parse_ref(trimmed) else {
                return Err(format!("Invalid Scripture reference '{trimmed}'."));
            };
            out.push(parsed.canonical);
        }
    } else if let Some(single) = op_val.get("ref").and_then(JsonVal::as_str) {
        let trimmed = single.trim();
        if !trimmed.is_empty() {
            let Some(parsed) = parse_ref(trimmed) else {
                return Err(format!("Invalid Scripture reference '{trimmed}'."));
            };
            out.push(parsed.canonical);
        }
    }
    Ok(out)
}

fn format_note_op_text(op_val: &JsonVal) -> Option<String> {
    if let Some(raw_text) = op_val.get("text").and_then(JsonVal::as_str) {
        let normalized = raw_text.replace("\r\n", "\n");
        let trimmed = normalized.trim_matches('\n');
        return Some(if trimmed.trim().is_empty() {
            String::new()
        } else {
            trimmed.to_string()
        });
    }
    if let Some(arr) = op_val.get("lines").and_then(JsonVal::as_arr) {
        let mut out: Vec<String> = Vec::new();
        for row in arr {
            let Some(raw_line) = row.get("text").and_then(JsonVal::as_str) else {
                continue;
            };
            let clean = raw_line.replace(['\r', '\n'], " ");
            let clean = clean.trim();
            if clean.is_empty() {
                continue;
            }
            let depth = row
                .get("depth")
                .and_then(JsonVal::as_i64)
                .unwrap_or(0)
                .clamp(0, 8) as usize;
            let indent = "  ".repeat(depth);
            let bullet = row.get("bullet").and_then(JsonVal::as_bool).unwrap_or(true);
            if bullet {
                out.push(format!("{indent}- {clean}"));
            } else {
                out.push(format!("{indent}{clean}"));
            }
        }
        return Some(out.join("\n"));
    }
    None
}

fn build_mark_stmt_line(
    style: &str,
    quote: Option<&str>,
    tags: &[String],
    tr: Option<&str>,
    by: &str,
    header_by: Option<&str>,
    date: Option<&str>,
    header_date: Option<&str>,
) -> String {
    let mut s = format!("  mark {style}");
    if let Some(q) = quote.filter(|q| !q.is_empty()) {
        s.push_str(" \"");
        s.push_str(&escape_leaf_quoted(q));
        s.push('"');
    }
    for t in tags {
        s.push(' ');
        s.push_str(t);
    }
    let mut meta: Vec<String> = Vec::new();
    if let Some(t) = tr {
        meta.push(format!("tr {t}"));
    }
    if header_by != Some(by) {
        meta.push(format!("by {}", format_actor(by)));
    }
    if let Some(d) = date.filter(|d| is_valid_iso_date(d) && header_date != Some(*d)) {
        meta.push(format!("date {d}"));
    }
    if !meta.is_empty() {
        s.push_str(" [");
        s.push_str(&meta.join(", "));
        s.push(']');
    }
    s
}

fn build_note_stmt_block(
    text: &str,
    tags: &[String],
    by: &str,
    header_by: Option<&str>,
    date: Option<&str>,
    header_date: Option<&str>,
) -> Vec<String> {
    let mut header = String::from("  note:");
    for t in tags {
        header.push(' ');
        header.push_str(t);
    }
    let mut meta: Vec<String> = Vec::new();
    if header_by != Some(by) {
        meta.push(format!("by {}", format_actor(by)));
    }
    if let Some(d) = date.filter(|d| is_valid_iso_date(d) && header_date != Some(*d)) {
        meta.push(format!("date {d}"));
    }
    if !meta.is_empty() {
        header.push_str(" [");
        header.push_str(&meta.join(", "));
        header.push(']');
    }
    let mut out = vec![header];
    for l in text.replace("\r\n", "\n").trim_matches('\n').split('\n') {
        let trimmed_end = l.trim_end();
        if trimmed_end.trim().is_empty() {
            out.push(String::new());
        } else {
            out.push(format!("    {trimmed_end}"));
        }
    }
    out
}

fn update_header_title_in_place(source: &str, raw_name: &str) -> String {
    let clean: String = raw_name.trim().chars().take(80).collect();
    if clean.is_empty() {
        return source.to_string();
    }
    let escaped = escape_leaf_quoted(&clean);
    let mut lines = split_lines_owned(source);
    let mut insert_at = 0usize;
    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        let is_top = !line.starts_with(' ') && !line.starts_with('\t');
        if is_top
            && (trimmed.starts_with('@')
                || trimmed.to_ascii_lowercase().starts_with("chain ")
                || trimmed.to_ascii_lowercase().starts_with("rule "))
        {
            break;
        }
        if is_top && trimmed.starts_with('#') && insert_at == i {
            insert_at = i + 1;
            continue;
        }
        if is_top
            && trimmed.len() >= 6
            && trimmed.as_bytes()[..6].eq_ignore_ascii_case(b"title ")
        {
            let (_code, comment) = split_inline_comment(line);
            lines[i] = if comment.is_empty() {
                format!("title \"{escaped}\"")
            } else {
                format!("title \"{escaped}\" {comment}")
            };
            return lines.join("\n");
        }
    }
    lines.insert(insert_at, format!("title \"{escaped}\""));
    lines.join("\n")
}

fn ensure_header_by_line(source: &str, actor: &str, _today_iso: &str) -> String {
    let wire_actor = format_actor(actor);
    if source.trim().is_empty() {
        return format!("title \"Personal\"\nv11n eng\nby {wire_actor}\n");
    }
    let parsed = parse_document(source);
    if parsed.header.by.is_some() {
        return source.to_string();
    }
    let mut lines = split_lines_owned(source);
    let mut insert_at = 0usize;
    for (i, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        let is_top = !line.starts_with(' ') && !line.starts_with('\t');
        if is_top && trimmed.starts_with('#') {
            insert_at = i + 1;
            continue;
        }
        if is_top
            && (trimmed.to_ascii_lowercase().starts_with("title ")
                || trimmed.to_ascii_lowercase().starts_with("v11n "))
        {
            insert_at = i + 1;
            continue;
        }
        break;
    }
    lines.insert(insert_at, format!("by {wire_actor}"));
    lines.join("\n")
}

fn remove_target_from_multi_xref_line(line: &str, target_canon: &str) -> Option<String> {
    let indent_len = line
        .bytes()
        .take_while(|b| *b == b' ' || *b == b'\t')
        .count();
    let indent = &line[..indent_len];
    let (code_part, comment_part) = split_inline_comment(&line[indent_len..]);
    let (body, bracket) = split_trailing_bracket(code_part);
    let arrow_info = if let Some(pos) = body.find("<->") {
        Some((pos, "<->"))
    } else {
        body.find("->").map(|pos| (pos, "->"))
    };
    let (arrow_pos, arrow) = arrow_info?;
    let prefix = body[..arrow_pos + arrow.len()].trim_end();
    let rest = body[arrow_pos + arrow.len()..].trim();
    let kept: Vec<&str> = rest
        .split(',')
        .map(str::trim)
        .filter(|seg| {
            !seg.is_empty()
                && parse_ref(seg)
                    .map(|p| p.canonical.as_str() != target_canon)
                    .unwrap_or(true)
        })
        .collect();
    if kept.is_empty() {
        return None;
    }
    let mut rebuilt = format!("{indent}{prefix} {}", kept.join(", "));
    if !bracket.is_empty() {
        rebuilt.push(' ');
        rebuilt.push_str(&bracket);
    }
    if !comment_part.is_empty() {
        rebuilt.push(' ');
        rebuilt.push_str(comment_part);
    }
    Some(rebuilt)
}

pub fn apply_structured_ops(
    source: &str,
    ops: &[JsonVal],
    actor: &str,
    today_iso: &str,
) -> StructuredOpsResult {
    let safe_actor_decoded = decode_actor_wire_full(actor.trim());
    let safe_actor = if safe_actor_decoded.is_empty() {
        "human:reader"
    } else {
        safe_actor_decoded.as_ref()
    };
    let safe_today = if is_valid_iso_date(today_iso.trim()) {
        today_iso.trim()
    } else {
        "2026-01-01"
    };

    let initial_doc = parse_document(source);
    let orig_title = initial_doc
        .header
        .title
        .clone()
        .unwrap_or_else(|| "Personal".to_string());
    let mut cur = ensure_header_by_line(source, safe_actor, safe_today);

    for op_val in ops {
        let Some(op_name) = op_val.get("op").and_then(JsonVal::as_str) else {
            return StructuredOpsResult {
                source: source.to_string(),
                changed: false,
                library_name: orig_title,
                error: Some("Each operation in 'ops' must include a string 'op' field.".to_string()),
            };
        };

        match op_name {
            "library.rename" => {
                let Some(name) = op_val.get("name").and_then(JsonVal::as_str) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some("library.rename requires a 'name' string.".to_string()),
                    };
                };
                if !name.trim().is_empty() {
                    cur = update_header_title_in_place(&cur, name);
                }
            }
            "mark.set" => {
                let refs = match collect_refs_from_op(op_val) {
                    Ok(r) => r,
                    Err(e) => {
                        return StructuredOpsResult {
                            source: source.to_string(),
                            changed: false,
                            library_name: orig_title,
                            error: Some(e),
                        };
                    }
                };
                let raw_style = op_val
                    .get("style")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("gold");
                let (style, custom_tag) = route_color_to_leaf_style(raw_style);
                let has_explicit_tags = op_val.get("tags").and_then(JsonVal::as_arr).is_some();
                let mut explicit_tags: Vec<String> = Vec::new();
                if let Some(arr) = op_val.get("tags").and_then(JsonVal::as_arr) {
                    for item in arr {
                        if let Some(raw_t) = item.as_str() {
                            if let Some(nt) = normalize_tag(raw_t) {
                                if !explicit_tags.contains(&nt) {
                                    explicit_tags.push(nt);
                                }
                            }
                        }
                    }
                }
                if let Some(ref ct) = custom_tag {
                    if !explicit_tags.contains(ct) {
                        explicit_tags.push(ct.clone());
                    }
                }
                explicit_tags.sort();

                let quote: Option<String> = op_val
                    .get("quote")
                    .and_then(JsonVal::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let tr: Option<String> = op_val
                    .get("tr")
                    .and_then(JsonVal::as_str)
                    .map(|s| s.trim().to_ascii_uppercase())
                    .filter(|s| is_valid_tr_code(s));
                let date = op_val
                    .get("date")
                    .and_then(JsonVal::as_str)
                    .map(str::trim)
                    .filter(|d| is_valid_iso_date(d))
                    .unwrap_or(safe_today);

                for canon_ref in refs {
                    let doc = parse_document(&cur);
                    let doc_by = doc.header.by.as_deref();
                    let doc_date = doc.header.date.as_deref();
                    let eff_actor = if safe_actor.is_empty() {
                        doc_by.unwrap_or("human:reader")
                    } else {
                        safe_actor
                    };

                    let mut matching: Vec<(usize, String, Option<String>, Vec<String>)> = Vec::new();
                    for a in &doc.artifacts {
                        if let Artifact::Mark {
                            line,
                            ref_str,
                            style: ex_style,
                            quote: ex_quote,
                            tr: ex_tr,
                            tags: ex_tags,
                            blame,
                            ..
                        } = a
                        {
                            if ref_str == &canon_ref
                                && ex_quote == &quote
                                && is_verified_human_blame(blame)
                            {
                                matching.push((
                                    *line,
                                    ex_style.clone(),
                                    ex_tr.clone(),
                                    ex_tags.clone(),
                                ));
                            }
                        }
                    }

                    let mut next_tags: Vec<String> = if has_explicit_tags {
                        explicit_tags.clone()
                    } else if let Some((_, _, _, ex_tags)) = matching.first() {
                        let mut inherited: Vec<String> = ex_tags
                            .iter()
                            .filter(|t| !t.to_ascii_lowercase().starts_with("#color-"))
                            .cloned()
                            .collect();
                        if let Some(ref ct) = custom_tag {
                            if !inherited.contains(ct) {
                                inherited.push(ct.clone());
                            }
                        }
                        inherited.sort();
                        inherited
                    } else {
                        explicit_tags.clone()
                    };
                    next_tags.sort();
                    next_tags.dedup();

                    if matching.len() == 1 {
                        let (_, ref ex_style, ref ex_tr, ref ex_tags) = matching[0];
                        let mut sorted_ex = ex_tags.clone();
                        sorted_ex.sort();
                        if ex_style == style && ex_tr == &tr && sorted_ex == next_tags {
                            continue;
                        }
                    }

                    let stmt = build_mark_stmt_line(
                        style,
                        quote.as_deref(),
                        &next_tags,
                        tr.as_deref(),
                        eff_actor,
                        doc_by,
                        Some(date),
                        doc_date,
                    );

                    if !matching.is_empty() {
                        // Delete duplicate verified human marks from bottom up, replace first in-place
                        let mut line_nums: Vec<usize> = matching.iter().map(|m| m.0).collect();
                        line_nums.sort_unstable();
                        line_nums.dedup();
                        for &extra_line in line_nums[1..].iter().rev() {
                            cur = delete_lines(&cur, extra_line, extra_line);
                        }
                        let keep_line = line_nums[0];
                        let mut lines = split_lines_owned(&cur);
                        if keep_line >= 1 && keep_line <= lines.len() {
                            let (_code, comment) = split_inline_comment(&lines[keep_line - 1]);
                            lines[keep_line - 1] = if comment.is_empty() {
                                stmt
                            } else {
                                format!("{stmt} {comment}")
                            };
                            cur = lines.join("\n");
                        }
                    } else {
                        cur = insert_into_ref_block(&cur, &canon_ref, &stmt);
                    }
                }
            }
            "mark.remove" => {
                let refs = match collect_refs_from_op(op_val) {
                    Ok(r) => r,
                    Err(e) => {
                        return StructuredOpsResult {
                            source: source.to_string(),
                            changed: false,
                            library_name: orig_title,
                            error: Some(e),
                        };
                    }
                };
                let mut remove_exact: HashSet<String> = HashSet::new();
                let mut remove_verses: HashSet<String> = HashSet::new();
                for r in refs {
                    remove_exact.insert(r.clone());
                    for v in expand_ref_to_verses(&r) {
                        remove_verses.insert(v);
                    }
                }
                if remove_exact.is_empty() {
                    continue;
                }

                let doc = parse_document(&cur);
                let doc_by = doc.header.by.clone();
                let doc_date = doc.header.date.clone();
                let mut delete_targets: Vec<usize> = Vec::new();
                let mut split_inserts: Vec<(String, String)> = Vec::new();

                for a in &doc.artifacts {
                    if let Artifact::Mark {
                        line,
                        ref_str,
                        style,
                        quote,
                        tr,
                        tags,
                        blame,
                        ..
                    } = a
                    {
                        if !is_verified_human_blame(blame) {
                            continue;
                        }
                        if remove_exact.contains(ref_str) {
                            delete_targets.push(*line);
                            continue;
                        }
                        let expanded = expand_ref_to_verses(ref_str);
                        if expanded.iter().any(|v| remove_verses.contains(v)) {
                            delete_targets.push(*line);
                            if expanded.len() > 1 {
                                let stmt = build_mark_stmt_line(
                                    style,
                                    quote.as_deref(),
                                    tags,
                                    tr.as_deref(),
                                    &blame.by,
                                    doc_by.as_deref(),
                                    blame.date.as_deref(),
                                    doc_date.as_deref(),
                                );
                                for v in expanded {
                                    if !remove_verses.contains(&v) {
                                        split_inserts.push((v, stmt.clone()));
                                    }
                                }
                            }
                        }
                    }
                }

                delete_targets.sort_unstable();
                delete_targets.dedup();
                for ln in delete_targets.into_iter().rev() {
                    cur = delete_lines(&cur, ln, ln);
                }
                for (v, stmt) in split_inserts {
                    cur = insert_into_ref_block(&cur, &v, &stmt);
                }
            }
            "note.set" => {
                let Some(raw_ref) = op_val.get("ref").and_then(JsonVal::as_str) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some("note.set requires a 'ref' string.".to_string()),
                    };
                };
                let Some(parsed_ref) = parse_ref(raw_ref.trim()) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some(format!("Invalid Scripture reference '{}'.", raw_ref.trim())),
                    };
                };
                let canon_ref = parsed_ref.canonical;
                let text = format_note_op_text(op_val).unwrap_or_default();

                let has_explicit_tags = op_val.get("tags").and_then(JsonVal::as_arr).is_some();
                let mut explicit_tags: Vec<String> = Vec::new();
                if let Some(arr) = op_val.get("tags").and_then(JsonVal::as_arr) {
                    for item in arr {
                        if let Some(raw_t) = item.as_str() {
                            if let Some(nt) = normalize_tag(raw_t) {
                                if !explicit_tags.contains(&nt) {
                                    explicit_tags.push(nt);
                                }
                            }
                        }
                    }
                }
                explicit_tags.sort();

                let date = op_val
                    .get("date")
                    .and_then(JsonVal::as_str)
                    .map(str::trim)
                    .filter(|d| is_valid_iso_date(d))
                    .unwrap_or(safe_today);

                let doc = parse_document(&cur);
                let doc_by = doc.header.by.as_deref();
                let doc_date = doc.header.date.as_deref();
                let eff_actor = if safe_actor.is_empty() {
                    doc_by.unwrap_or("human:reader")
                } else {
                    safe_actor
                };

                let mut existing: Vec<(usize, usize, String, Vec<String>)> = Vec::new();
                for a in &doc.artifacts {
                    if let Artifact::Note {
                        line,
                        end_line,
                        ref_str,
                        text: ex_text,
                        tags: ex_tags,
                        blame,
                        ..
                    } = a
                    {
                        if ref_str == &canon_ref && is_verified_human_blame(blame) {
                            existing.push((*line, *end_line, ex_text.clone(), ex_tags.clone()));
                        }
                    }
                }

                if text.trim().is_empty() {
                    existing.sort_by_key(|e| e.0);
                    for (s_ln, e_ln, _, _) in existing.into_iter().rev() {
                        cur = delete_lines(&cur, s_ln, e_ln);
                    }
                    continue;
                }

                let mut next_tags = if has_explicit_tags {
                    explicit_tags
                } else if existing.len() == 1 {
                    existing[0].3.clone()
                } else {
                    Vec::new()
                };
                next_tags.sort();
                next_tags.dedup();

                if existing.len() == 1 {
                    let cur_text = existing[0].2.replace("\r\n", "\n");
                    let mut cur_tags = existing[0].3.clone();
                    cur_tags.sort();
                    if cur_text.trim() == text.trim() && cur_tags == next_tags {
                        continue;
                    }
                }

                let block_lines = build_note_stmt_block(
                    &text,
                    &next_tags,
                    eff_actor,
                    doc_by,
                    Some(date),
                    doc_date,
                );

                if !existing.is_empty() {
                    existing.sort_by_key(|e| e.0);
                    for &(s_ln, e_ln, _, _) in existing[1..].iter().rev() {
                        cur = delete_lines(&cur, s_ln, e_ln);
                    }
                    let (keep_start, keep_end, _, _) = existing[0];
                    let mut lines = split_lines_owned(&cur);
                    let s_idx = keep_start.saturating_sub(1);
                    if s_idx < lines.len() {
                        let count = keep_end
                            .saturating_sub(keep_start)
                            .saturating_add(1)
                            .max(1)
                            .min(lines.len() - s_idx);
                        lines.splice(s_idx..s_idx + count, block_lines);
                        cur = lines.join("\n");
                    }
                } else {
                    cur = insert_into_ref_block(&cur, &canon_ref, &block_lines.join("\n"));
                }
            }
            "note.remove" => {
                let Some(raw_ref) = op_val.get("ref").and_then(JsonVal::as_str) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some("note.remove requires a 'ref' string.".to_string()),
                    };
                };
                let Some(parsed_ref) = parse_ref(raw_ref.trim()) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some(format!("Invalid Scripture reference '{}'.", raw_ref.trim())),
                    };
                };
                let canon_ref = parsed_ref.canonical;
                let doc = parse_document(&cur);
                let mut spans: Vec<(usize, usize)> = doc
                    .artifacts
                    .iter()
                    .filter_map(|a| match a {
                        Artifact::Note {
                            line,
                            end_line,
                            ref_str,
                            blame,
                            ..
                        } if ref_str == &canon_ref && is_verified_human_blame(blame) => {
                            Some((*line, *end_line))
                        }
                        _ => None,
                    })
                    .collect();
                spans.sort_by_key(|s| s.0);
                for (s_ln, e_ln) in spans.into_iter().rev() {
                    cur = delete_lines(&cur, s_ln, e_ln);
                }
            }
            "read.set" => {
                let refs = match collect_refs_from_op(op_val) {
                    Ok(r) => r,
                    Err(e) => {
                        return StructuredOpsResult {
                            source: source.to_string(),
                            changed: false,
                            library_name: orig_title,
                            error: Some(e),
                        };
                    }
                };
                let done = op_val
                    .get("done")
                    .and_then(JsonVal::as_bool)
                    .unwrap_or(true);
                let date = op_val
                    .get("date")
                    .and_then(JsonVal::as_str)
                    .map(str::trim)
                    .filter(|d| is_valid_iso_date(d))
                    .unwrap_or(safe_today);
                let plan: Option<String> = op_val
                    .get("plan")
                    .and_then(JsonVal::as_str)
                    .map(|s| s.trim().chars().take(120).collect::<String>())
                    .filter(|s| !s.is_empty());
                let tr: Option<String> = op_val
                    .get("tr")
                    .and_then(JsonVal::as_str)
                    .map(|s| s.trim().to_ascii_uppercase())
                    .filter(|s| is_valid_tr_code(s));

                if done {
                    for canon_ref in refs {
                        let doc = parse_document(&cur);
                        let exists = doc.artifacts.iter().any(|a| match a {
                            Artifact::Read {
                                ref_str,
                                date: ex_date,
                                plan: ex_plan,
                                ..
                            } => ref_str == &canon_ref && ex_date == date && ex_plan == &plan,
                            _ => false,
                        });
                        if exists {
                            continue;
                        }
                        let mut meta: Vec<String> = Vec::new();
                        if let Some(ref p) = plan {
                            meta.push(format!("plan \"{}\"", escape_leaf_quoted(p)));
                        }
                        if let Some(ref t) = tr {
                            meta.push(format!("tr {t}"));
                        }
                        if doc.header.by.as_deref() != Some(safe_actor) {
                            meta.push(format!("by {}", format_actor(safe_actor)));
                        }
                        let stmt = if meta.is_empty() {
                            format!("  read {date}")
                        } else {
                            format!("  read {date} [{}]", meta.join(", "))
                        };
                        cur = insert_into_ref_block(&cur, &canon_ref, &stmt);
                    }
                } else {
                    let ref_set: HashSet<String> = refs.into_iter().collect();
                    let doc = parse_document(&cur);
                    let mut remove_lines: Vec<usize> = doc
                        .artifacts
                        .iter()
                        .filter_map(|a| match a {
                            Artifact::Read {
                                line,
                                ref_str,
                                date: ex_date,
                                plan: ex_plan,
                                blame,
                                ..
                            } if is_verified_human_blame(blame)
                                && ref_set.contains(ref_str)
                                && (ex_date == date
                                    || (plan.is_some() && ex_plan == &plan)) =>
                            {
                                Some(*line)
                            }
                            _ => None,
                        })
                        .collect();
                    remove_lines.sort_unstable();
                    remove_lines.dedup();
                    for ln in remove_lines.into_iter().rev() {
                        cur = delete_lines(&cur, ln, ln);
                    }
                }
            }
            "read.clearPlan" => {
                let plan = op_val
                    .get("plan")
                    .and_then(JsonVal::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if plan.is_empty() {
                    continue;
                }
                let doc = parse_document(&cur);
                let mut remove_lines: Vec<usize> = doc
                    .artifacts
                    .iter()
                    .filter_map(|a| match a {
                        Artifact::Read {
                            line,
                            plan: ex_plan,
                            blame,
                            ..
                        } if is_verified_human_blame(blame)
                            && ex_plan.as_deref() == Some(plan) =>
                        {
                            Some(*line)
                        }
                        _ => None,
                    })
                    .collect();
                remove_lines.sort_unstable();
                remove_lines.dedup();
                for ln in remove_lines.into_iter().rev() {
                    cur = delete_lines(&cur, ln, ln);
                }
            }
            "xref.add" => {
                let raw_from = op_val
                    .get("from")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .trim();
                let raw_to = op_val
                    .get("to")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .trim();
                let Some(from_p) = parse_ref(raw_from) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some(format!("Invalid xref 'from' reference '{raw_from}'.")),
                    };
                };
                let Some(to_p) = parse_ref(raw_to) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some(format!("Invalid xref 'to' reference '{raw_to}'.")),
                    };
                };
                let bidirectional = op_val
                    .get("bidirectional")
                    .and_then(JsonVal::as_bool)
                    .unwrap_or(false);
                let rel_raw = op_val
                    .get("rel")
                    .and_then(JsonVal::as_str)
                    .map(str::trim)
                    .unwrap_or("see");
                let rel = match rel_raw {
                    "quotes" | "alludes" | "fulfills" | "parallel" | "contrasts" | "see" => rel_raw,
                    _ => "see",
                };
                let doc = parse_document(&cur);
                let dup = doc.artifacts.iter().any(|a| match a {
                    Artifact::Xref {
                        from,
                        to,
                        bidirectional: ex_bidir,
                        rel: ex_rel,
                        ..
                    } => {
                        from == &from_p.canonical
                            && to == &to_p.canonical
                            && *ex_bidir == bidirectional
                            && ex_rel == rel
                    }
                    _ => false,
                });
                if !dup {
                    let doc_date = doc.header.date.as_deref();
                    let date_opt = if doc_date == Some(safe_today) {
                        None
                    } else {
                        Some(safe_today)
                    };
                    cur = apply_gui_xref_dated(
                        &cur,
                        &from_p.canonical,
                        &to_p.canonical,
                        safe_actor,
                        bidirectional,
                        Some(rel),
                        date_opt,
                    );
                }
            }
            "xref.remove" => {
                let raw_from = op_val
                    .get("from")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .trim();
                let raw_to = op_val
                    .get("to")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .trim();
                let Some(from_p) = parse_ref(raw_from) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some(format!("Invalid xref 'from' reference '{raw_from}'.")),
                    };
                };
                let Some(to_p) = parse_ref(raw_to) else {
                    return StructuredOpsResult {
                        source: source.to_string(),
                        changed: false,
                        library_name: orig_title,
                        error: Some(format!("Invalid xref 'to' reference '{raw_to}'.")),
                    };
                };
                let doc = parse_document(&cur);
                let mut matched_lines: Vec<usize> = doc
                    .artifacts
                    .iter()
                    .filter_map(|a| match a {
                        Artifact::Xref {
                            line,
                            from,
                            to,
                            from_chain,
                            blame,
                            ..
                        } if !*from_chain
                            && from == &from_p.canonical
                            && to == &to_p.canonical
                            && is_verified_human_blame(blame) =>
                        {
                            Some(*line)
                        }
                        _ => None,
                    })
                    .collect();
                matched_lines.sort_unstable();
                matched_lines.dedup();
                for ln in matched_lines.into_iter().rev() {
                    let line_xref_count = doc
                        .artifacts
                        .iter()
                        .filter(|a| matches!(a, Artifact::Xref { line, from_chain: false, .. } if *line == ln))
                        .count();
                    if line_xref_count <= 1 {
                        cur = delete_lines(&cur, ln, ln);
                    } else {
                        let mut lines = split_lines_owned(&cur);
                        if ln >= 1 && ln <= lines.len() {
                            if let Some(updated) =
                                remove_target_from_multi_xref_line(&lines[ln - 1], &to_p.canonical)
                            {
                                lines[ln - 1] = updated;
                                cur = lines.join("\n");
                            } else {
                                cur = delete_lines(&cur, ln, ln);
                            }
                        }
                    }
                }
            }
            other => {
                return StructuredOpsResult {
                    source: source.to_string(),
                    changed: false,
                    library_name: orig_title,
                    error: Some(format!("Unknown structured mutation op '{other}'.")),
                };
            }
        }
    }

    let final_source = if cur.trim().is_empty() {
        String::new()
    } else {
        format!("{}\n", cur.trim_end())
    };
    let final_doc = parse_document(&final_source);
    let final_title = final_doc
        .header
        .title
        .clone()
        .unwrap_or_else(|| orig_title.clone());
    let changed = final_title != orig_title
        || crate::workspace::has_semantic_leaf_changes(source, &final_source);
    StructuredOpsResult {
        source: final_source,
        changed,
        library_name: final_title,
        error: None,
    }
}

#[derive(Debug, Clone)]
pub struct ShareSliceResult {
    pub ok: bool,
    pub leaf_source: String,
    pub title: String,
    pub author: String,
    pub artifact_count: usize,
    pub chain_count: usize,
    pub rule_count: usize,
    pub passage_count: usize,
    pub book_count: usize,
    pub error: Option<String>,
}

impl ShareSliceResult {
    fn err(message: impl Into<String>, title: impl Into<String>) -> Self {
        Self {
            ok: false,
            leaf_source: String::new(),
            title: title.into(),
            author: String::new(),
            artifact_count: 0,
            chain_count: 0,
            rule_count: 0,
            passage_count: 0,
            book_count: 0,
            error: Some(message.into()),
        }
    }

    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(self.leaf_source.len() + 256);
        out.push_str("{\"ok\":");
        out.push_str(if self.ok { "true" } else { "false" });
        out.push_str(",\"leafSource\":");
        push_json_escaped(&mut out, &self.leaf_source);
        out.push_str(",\"title\":");
        push_json_escaped(&mut out, &self.title);
        out.push_str(",\"author\":");
        push_json_escaped(&mut out, &self.author);
        out.push_str(",\"artifactCount\":");
        push_json_usize(&mut out, self.artifact_count);
        out.push_str(",\"chainCount\":");
        push_json_usize(&mut out, self.chain_count);
        out.push_str(",\"ruleCount\":");
        push_json_usize(&mut out, self.rule_count);
        out.push_str(",\"passageCount\":");
        push_json_usize(&mut out, self.passage_count);
        out.push_str(",\"bookCount\":");
        push_json_usize(&mut out, self.book_count);
        out.push_str(",\"error\":");
        push_json_opt_str(&mut out, self.error.as_deref());
        out.push('}');
        out
    }
}

fn where_ast_requires_corpus(ast: &WhereAst, target: &str) -> bool {
    match ast {
        WhereAst::True => false,
        WhereAst::Or(a, b) | WhereAst::And(a, b) => {
            where_ast_requires_corpus(a, target) || where_ast_requires_corpus(b, target)
        }
        WhereAst::Not(inner) => where_ast_requires_corpus(inner, target),
        WhereAst::Cmp { field, .. } => {
            let base = field
                .split('[')
                .next()
                .unwrap_or(field)
                .to_ascii_lowercase();
            matches!(base.as_str(), "word" | "strongs" | "entity")
                || (matches!(target, "verses" | "chapters") && base == "text")
        }
    }
}

fn is_simple_tag_token(raw: &str) -> bool {
    crate::parser::is_valid_tag(raw)
}

fn is_strongs_token(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    (2..=6).contains(&bytes.len())
        && matches!(bytes[0], b'G' | b'g' | b'H' | b'h')
        && bytes[1..].iter().all(u8::is_ascii_digit)
}

fn starts_with_query_target(raw: &str) -> bool {
    let first = raw.split_whitespace().next().unwrap_or("");
    matches!(
        first.to_ascii_lowercase().as_str(),
        "verses" | "chapters" | "marks" | "xrefs" | "notes" | "reads" | "artifacts" | "chains"
    )
}

fn resolve_share_query(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Enter a query, tag (e.g. #romans), or passage.".to_string());
    }
    if starts_with_query_target(trimmed) {
        return Ok(trimmed.to_string());
    }
    if is_simple_tag_token(trimmed) {
        return Ok(format!("artifacts where tag = {trimmed}"));
    }
    if is_strongs_token(trimmed) {
        return Ok(format!(
            "verses where strongs = {}",
            trimmed.to_ascii_uppercase()
        ));
    }
    if let Some(lifted) = lift_query(trimmed) {
        return Ok(lifted);
    }
    let wrapped = format!("artifacts where {trimmed}");
    if parse_top_level_query(&wrapped).is_ok() {
        return Ok(wrapped);
    }
    Err(
        "Invalid share query. Try a tag like #romans, a passage like ROM.8, or notes where tag = #sermon."
            .to_string(),
    )
}

fn artifact_kind_and_line(a: &Artifact) -> (&'static str, usize, &str, bool) {
    match a {
        Artifact::Mark { line, ref_str, .. } => ("mark", *line, ref_str.as_str(), false),
        Artifact::Xref {
            line,
            from,
            from_chain,
            ..
        } => ("xref", *line, from.as_str(), *from_chain),
        Artifact::Note { line, ref_str, .. } => ("note", *line, ref_str.as_str(), false),
        Artifact::Read { line, ref_str, .. } => ("read", *line, ref_str.as_str(), false),
    }
}

/// Produces a clean, privacy-safe, standalone canonical `.leaf` document for a share link or
/// Live Space. Always evaluates at the individual artifact level (so private notes on the same
/// verse as a shared `#tag` never leak), strips `:::` draft scratchpads, and never emits the
/// filter expression inside the resulting `.leaf` file.
pub fn slice_leaf_for_share(
    source: &str,
    scope_kind: &str,
    scope_ref: &str,
    title_override: Option<&str>,
    allow_empty: bool,
    corpus: Option<&CorpusIndex>,
) -> ShareSliceResult {
    let doc = parse_document(source);
    let clean_override: Option<String> = title_override
        .map(|t| {
            t.replace(['\r', '\n'], " ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        })
        .filter(|t| !t.is_empty());
    let doc_title = doc
        .header
        .title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let header_v11n = if doc.header.v11n.trim().is_empty() {
        "eng".to_string()
    } else {
        doc.header.v11n.clone()
    };
    let header_by = doc
        .header
        .by
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("human:reader")
        .to_string();
    let header_date = doc
        .header
        .date
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let kind_norm = scope_kind.trim().to_ascii_lowercase();
    let trimmed_ref = scope_ref.trim();

    let (artifacts, chains, rules, default_title) = match kind_norm.as_str() {
        "" | "full" => {
            let direct: Vec<Artifact> = doc
                .artifacts
                .iter()
                .filter(|a| !artifact_kind_and_line(a).3)
                .cloned()
                .collect();
            let title = doc_title.clone().unwrap_or_else(|| "Shared Bible Study".to_string());
            (direct, doc.chains.clone(), doc.rules.clone(), title)
        }
        "chapter" | "book" => {
            let Some(parsed) = parse_ref(trimmed_ref) else {
                return ShareSliceResult::err(
                    "Invalid passage scope for share.",
                    clean_override.unwrap_or_else(|| "Shared Bible Study".to_string()),
                );
            };
            let scope = if kind_norm == "book" {
                parsed.book.clone()
            } else if let Some(ch) = parsed.chapter {
                format!("{}.{ch}", parsed.book)
            } else {
                parsed.canonical.clone()
            };
            let direct: Vec<Artifact> = doc
                .artifacts
                .iter()
                .filter(|a| {
                    let (_, _, r, from_chain) = artifact_kind_and_line(a);
                    !from_chain && ref_overlaps(r, &scope)
                })
                .cloned()
                .collect();
            let matched_chains = doc
                .chains
                .iter()
                .filter(|c| c.refs.iter().any(|r| ref_overlaps(r, &scope)))
                .cloned()
                .collect();
            let label = human_ref_label(&scope);
            let title = match &doc_title {
                Some(dt) => format!("{label} — {dt}"),
                None => label,
            };
            (direct, matched_chains, Vec::new(), title)
        }
        "query" => {
            if trimmed_ref.is_empty() {
                return ShareSliceResult::err(
                    "Enter a query, tag (e.g. #romans), or passage.",
                    clean_override.unwrap_or_else(|| "Shared Bible Study".to_string()),
                );
            }
            if let Some(parsed) = parse_ref(trimmed_ref) {
                let scope = parsed.canonical.clone();
                let direct: Vec<Artifact> = doc
                    .artifacts
                    .iter()
                    .filter(|a| {
                        let (_, _, r, from_chain) = artifact_kind_and_line(a);
                        !from_chain && ref_overlaps(r, &scope)
                    })
                    .cloned()
                    .collect();
                let matched_chains = doc
                    .chains
                    .iter()
                    .filter(|c| c.refs.iter().any(|r| ref_overlaps(r, &scope)))
                    .cloned()
                    .collect();
                let label = human_ref_label(&scope);
                let title = match &doc_title {
                    Some(dt) => format!("{label} — {dt}"),
                    None => label,
                };
                (direct, matched_chains, Vec::new(), title)
            } else {
                let resolved = match resolve_share_query(trimmed_ref) {
                    Ok(q) => q,
                    Err(e) => {
                        return ShareSliceResult::err(
                            e,
                            clean_override.unwrap_or_else(|| "Shared Bible Study".to_string()),
                        );
                    }
                };
                let parsed_q = match parse_top_level_query(&resolved) {
                    Ok(pq) => pq,
                    Err(e) => {
                        return ShareSliceResult::err(
                            e,
                            clean_override.unwrap_or_else(|| "Shared Bible Study".to_string()),
                        );
                    }
                };
                if corpus.is_none() {
                    let corpus_msg = "Live links support full study, chapter, book, tag, author, kind, style, date, and verified filters (not verse-text or Strong's corpus queries).";
                    if matches!(parsed_q.target.as_str(), "verses" | "chapters") {
                        return ShareSliceResult::err(
                            corpus_msg,
                            clean_override.unwrap_or_else(|| "Shared Bible Study".to_string()),
                        );
                    }
                    if !parsed_q.where_expr.trim().is_empty() {
                        match parse_where_ast(&parsed_q.where_expr) {
                            Ok(ast) => {
                                if where_ast_requires_corpus(&ast, &parsed_q.target) {
                                    return ShareSliceResult::err(
                                        corpus_msg,
                                        clean_override
                                            .unwrap_or_else(|| "Shared Bible Study".to_string()),
                                    );
                                }
                            }
                            Err(e) => {
                                return ShareSliceResult::err(
                                    e,
                                    clean_override
                                        .unwrap_or_else(|| "Shared Bible Study".to_string()),
                                );
                            }
                        }
                    }
                }
                let eval = evaluate_query_with_index(&resolved, &doc, "BSB", corpus, false);
                if !eval.ok {
                    return ShareSliceResult::err(
                        eval.error.unwrap_or_else(|| "Invalid query.".to_string()),
                        clean_override.unwrap_or_else(|| "Shared Bible Study".to_string()),
                    );
                }
                let mut matched_art_lines: HashSet<(&str, usize)> = HashSet::new();
                let mut matched_chain_lines: HashSet<usize> = HashSet::new();
                for item in &eval.items {
                    if let Some(ln) = item.source_line {
                        match item.kind.as_str() {
                            "chain" => {
                                matched_chain_lines.insert(ln);
                            }
                            "mark" => {
                                matched_art_lines.insert(("mark", ln));
                            }
                            "note" => {
                                matched_art_lines.insert(("note", ln));
                            }
                            "xref" => {
                                matched_art_lines.insert(("xref", ln));
                            }
                            "read" => {
                                matched_art_lines.insert(("read", ln));
                            }
                            _ => {}
                        }
                    }
                }
                let direct: Vec<Artifact> = doc
                    .artifacts
                    .iter()
                    .filter(|a| {
                        let (k, ln, _, from_chain) = artifact_kind_and_line(a);
                        !from_chain && matched_art_lines.contains(&(k, ln))
                    })
                    .cloned()
                    .collect();
                let matched_chains = doc
                    .chains
                    .iter()
                    .filter(|c| matched_chain_lines.contains(&c.line))
                    .cloned()
                    .collect();
                let title = doc_title.clone().unwrap_or_else(|| "Shared Bible Study".to_string());
                (direct, matched_chains, Vec::new(), title)
            }
        }
        _ => {
            return ShareSliceResult::err(
                "Unsupported share scope. Use full, chapter, book, or query.",
                clean_override.unwrap_or_else(|| "Shared Bible Study".to_string()),
            );
        }
    };

    let final_title = clean_override.unwrap_or(default_title);
    if !allow_empty && artifacts.is_empty() && chains.is_empty() && rules.is_empty() {
        return ShareSliceResult::err("No annotations in your study match this scope.", final_title);
    }

    let mut passages: BTreeSet<String> = BTreeSet::new();
    let mut books: BTreeSet<String> = BTreeSet::new();
    for a in &artifacts {
        let (_, _, r, _) = artifact_kind_and_line(a);
        passages.insert(r.to_string());
        if let Some(p) = parse_ref(r) {
            books.insert(p.book);
        }
    }
    for c in &chains {
        for r in &c.refs {
            if let Some(p) = parse_ref(r) {
                books.insert(p.book);
            }
        }
    }

    let sliced_doc = ParsedDocument {
        header: DocHeader {
            title: Some(final_title.clone()),
            v11n: header_v11n,
            by: Some(header_by.clone()),
            date: header_date,
        },
        artifacts: artifacts.clone(),
        chains: chains.clone(),
        rules: rules.clone(),
        drafts: Vec::new(),
        diagnostics: Vec::new(),
    };
    let leaf_source = serialize_document(&sliced_doc);

    ShareSliceResult {
        ok: true,
        leaf_source,
        title: final_title,
        author: header_by,
        artifact_count: artifacts.len(),
        chain_count: chains.len(),
        rule_count: rules.len(),
        passage_count: passages.len(),
        book_count: books.len(),
        error: None,
    }
}

/// Extracts only the annotations (`mark`, `note`, `xref`, `read`, `chain`, `rule`) whose
/// 1-indexed declaration line is in `selected_lines`, preserving canonical header metadata,
/// per-artifact attribution (`by`, `via`, `date`, `verified`, `tr`, `tags`), and optionally
/// stamping normalized `extra_tags` on the selected subset.
pub fn slice_selected_artifacts(
    source: &str,
    selected_lines: &[usize],
    extra_tags: &[String],
) -> String {
    if selected_lines.is_empty() {
        return String::new();
    }
    let selected_set: HashSet<usize> = selected_lines.iter().copied().collect();
    let doc = parse_document(source);

    let artifacts: Vec<Artifact> = doc
        .artifacts
        .iter()
        .filter(|a| {
            let (_, ln, _, from_chain) = artifact_kind_and_line(a);
            !from_chain && selected_set.contains(&ln)
        })
        .cloned()
        .collect();
    let chains = doc
        .chains
        .iter()
        .filter(|c| selected_set.contains(&c.line))
        .cloned()
        .collect::<Vec<_>>();
    let rules = doc
        .rules
        .iter()
        .filter(|r| selected_set.contains(&r.line))
        .cloned()
        .collect::<Vec<_>>();

    if artifacts.is_empty() && chains.is_empty() && rules.is_empty() {
        return String::new();
    }

    let sliced_doc = ParsedDocument {
        header: DocHeader {
            title: doc.header.title.clone(),
            v11n: if doc.header.v11n.trim().is_empty() {
                "eng".to_string()
            } else {
                doc.header.v11n.clone()
            },
            by: doc.header.by.clone(),
            date: doc.header.date.clone(),
        },
        artifacts,
        chains,
        rules,
        drafts: Vec::new(),
        diagnostics: Vec::new(),
    };
    let serialized = serialize_document(&sliced_doc);

    let norm_tags: Vec<String> = extra_tags
        .iter()
        .filter_map(|t| normalize_tag(t))
        .collect();
    if norm_tags.is_empty() {
        return serialized;
    }

    let files = [LeafSourceFile {
        name: "selected.leaf".to_string(),
        source: serialized,
    }];
    combine_documents_to_source(
        &files,
        &CombineOptions {
            extra_tags: norm_tags,
            dedupe: true,
            order: OrderMode::Canonical,
            ..CombineOptions::default()
        },
    )
    .source
}

/// Appends a closed column-0 `::: [hint] [#tags...] ... :::` staging draft block to `source`.
/// Automatically extracts standalone `#tags` from `raw_text` (while preserving URL `#fragments`),
/// merges any explicit `extra_tags` and optional passage `hint`, and uses a longer colon fence
/// (`::::`) whenever the body itself contains a `:::` line.
pub fn stage_draft(
    source: &str,
    raw_text: &str,
    extra_tags: &[String],
    hint: Option<&str>,
    actor: &str,
) -> String {
    stage_draft_dated(source, raw_text, extra_tags, hint, actor, None)
}

pub(crate) fn stage_draft_dated(
    source: &str,
    raw_text: &str,
    extra_tags: &[String],
    hint: Option<&str>,
    actor: &str,
    date: Option<&str>,
) -> String {
    let mut tags: Vec<String> = Vec::new();
    for t in extra_tags {
        if let Some(norm) = normalize_tag(t) {
            if !tags.contains(&norm) {
                tags.push(norm);
            }
        }
    }

    let mut body_lines: Vec<String> = Vec::new();
    for raw_line in raw_text.replace("\r\n", "\n").lines() {
        let mut kept: Vec<&str> = Vec::new();
        for tok in raw_line.split_whitespace() {
            if tok.starts_with('#') && !tok.contains("://") {
                let clean = tok.trim_end_matches(|c: char| matches!(c, ',' | ';' | '.' | ':'));
                if let Some(norm) = normalize_tag(clean) {
                    if !tags.contains(&norm) {
                        tags.push(norm);
                    }
                    continue;
                }
            }
            kept.push(tok);
        }
        let cleaned = kept.join(" ");
        if !cleaned.is_empty() || !body_lines.is_empty() {
            body_lines.push(cleaned);
        }
    }
    while body_lines.last().is_some_and(|l| l.trim().is_empty()) {
        body_lines.pop();
    }
    if body_lines.is_empty() {
        return source.to_string();
    }

    let max_body_colons = body_lines
        .iter()
        .map(|l| l.trim_start().bytes().take_while(|&b| b == b':').count())
        .max()
        .unwrap_or(0);
    let fence = ":".repeat(max_body_colons.saturating_add(1).max(3));

    let mut header_parts: Vec<String> = Vec::new();
    if let Some(h) = hint.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(p) = parse_ref(h.trim_start_matches('@').trim()) {
            header_parts.push(p.canonical);
        } else {
            header_parts.push(h.to_string());
        }
    }
    for t in &tags {
        header_parts.push(t.clone());
    }
    if let Some(d) = date.map(str::trim).filter(|d| is_valid_iso_date(d)) {
        header_parts.push(format!("[date {d}]"));
    }

    let open_line = if header_parts.is_empty() {
        fence.clone()
    } else {
        format!("{fence} {}", header_parts.join(" "))
    };
    let draft_block = format!("{open_line}\n{}\n{fence}", body_lines.join("\n"));

    let base = source.trim_end();
    if base.is_empty() {
        let who = if actor.trim().is_empty() {
            "human:reader"
        } else {
            actor.trim()
        };
        format!("by {who}\n\n{draft_block}\n")
    } else {
        format!("{base}\n\n{draft_block}\n")
    }
}

/// Unified JSON dispatcher for all deterministic `.leaf` mutations (shared by WASM and C-FFI).
pub fn apply_mutation_json(raw: &str) -> String {
    apply_mutation_json_with_corpus(raw, None)
}

/// Unified JSON dispatcher with optional loaded `CorpusIndex` for corpus-backed query scopes.
pub fn apply_mutation_json_with_corpus(raw: &str, corpus: Option<&CorpusIndex>) -> String {
    let Ok(val) = parse_json(raw) else {
        return String::new();
    };
    let op = val.get("op").and_then(JsonVal::as_str).unwrap_or("");
    let source = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let actor = val
        .get("actor")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("human:reader");

    match op {
        "insertIntoRefBlock" => {
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            let stmt = val.get("stmt").and_then(JsonVal::as_str).unwrap_or("");
            insert_into_ref_block(source, ref_str, stmt)
        }
        "stampStatementLineDate" => {
            let line_num = val
                .get("lineNum")
                .and_then(JsonVal::as_i64)
                .unwrap_or(0)
                .max(0) as usize;
            let date = val.get("date").and_then(JsonVal::as_str).unwrap_or("");
            stamp_statement_line_date(source, line_num, date)
        }
        "batchApplyLines" => {
            let lines_1based: Vec<usize> = val
                .get("lines")
                .and_then(JsonVal::as_arr)
                .map(|arr| {
                    arr.iter()
                        .filter_map(JsonVal::as_i64)
                        .filter(|&n| n > 0)
                        .map(|n| n as usize)
                        .collect()
                })
                .unwrap_or_default();
            let action = val.get("action").and_then(JsonVal::as_str).unwrap_or("");
            let value = val.get("value").and_then(JsonVal::as_str).unwrap_or("");
            let date = val.get("date").and_then(JsonVal::as_str);
            batch_apply_lines(source, &lines_1based, action, value, actor, date)
        }
        "applyGuiMark" => {
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            let style = val.get("style").and_then(JsonVal::as_str).unwrap_or("gold");
            let date = val.get("date").and_then(JsonVal::as_str);
            apply_gui_mark_dated(source, ref_str, style, actor, date)
        }
        "applyGuiPhraseMark" => {
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            let style = val.get("style").and_then(JsonVal::as_str).unwrap_or("gold");
            let phrase = val.get("phrase").and_then(JsonVal::as_str).unwrap_or("");
            let tr = val.get("tr").and_then(JsonVal::as_str);
            let date = val.get("date").and_then(JsonVal::as_str);
            apply_gui_phrase_mark_dated(source, ref_str, style, phrase, actor, tr, date)
        }
        "applyGuiXref" => {
            let anchor_ref = val.get("anchorRef").and_then(JsonVal::as_str).unwrap_or("");
            let target_ref = val.get("targetRef").and_then(JsonVal::as_str).unwrap_or("");
            let bidirectional = val
                .get("bidirectional")
                .and_then(JsonVal::as_bool)
                .unwrap_or(false);
            let rel = val.get("rel").and_then(JsonVal::as_str);
            let date = val.get("date").and_then(JsonVal::as_str);
            apply_gui_xref_dated(source, anchor_ref, target_ref, actor, bidirectional, rel, date)
        }
        "setGuiXrefDirection" => {
            let anchor_ref = val.get("anchorRef").and_then(JsonVal::as_str).unwrap_or("");
            let target_ref = val.get("targetRef").and_then(JsonVal::as_str).unwrap_or("");
            let direction = val.get("direction").and_then(JsonVal::as_str).unwrap_or("out");
            let rel = val.get("rel").and_then(JsonVal::as_str);
            let date = val.get("date").and_then(JsonVal::as_str);
            set_gui_xref_direction(source, anchor_ref, target_ref, direction, actor, rel, date)
        }
        "applyGuiRead" => {
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            let date = val
                .get("date")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("2026-12-15");
            let plan = val.get("plan").and_then(JsonVal::as_str);
            apply_gui_read(source, ref_str, date, plan, actor)
        }
        "applyInlineInput" => {
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            let input = val.get("input").and_then(JsonVal::as_str).unwrap_or("");
            let date = val
                .get("date")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("");
            apply_inline_input(source, ref_str, input, actor, date)
        }
        "updateNoteLines" => {
            let start_line = val
                .get("startLine")
                .and_then(JsonVal::as_i64)
                .unwrap_or(1)
                .max(1) as usize;
            let end_line = val
                .get("endLine")
                .and_then(JsonVal::as_i64)
                .unwrap_or(start_line as i64)
                .max(start_line as i64) as usize;
            let next_text = val.get("nextText").and_then(JsonVal::as_str).unwrap_or("");
            update_note_lines(source, start_line, end_line, next_text)
        }
        "deleteLines" => {
            let start_line = val
                .get("startLine")
                .and_then(JsonVal::as_i64)
                .unwrap_or(1)
                .max(1) as usize;
            let end_line = val
                .get("endLine")
                .and_then(JsonVal::as_i64)
                .unwrap_or(start_line as i64)
                .max(start_line as i64) as usize;
            delete_lines(source, start_line, end_line)
        }
        "verifyLine" => {
            let line_num = val
                .get("lineNum")
                .and_then(JsonVal::as_i64)
                .unwrap_or(1)
                .max(1) as usize;
            let verifier = val
                .get("verifier")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(actor);
            let date = val
                .get("date")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or("2026-12-15");
            verify_line(source, line_num, verifier, date)
        }
        "applyRule" => {
            let rule_name = val.get("ruleName").and_then(JsonVal::as_str).unwrap_or("");
            let where_expr = val.get("whereExpr").and_then(JsonVal::as_str).unwrap_or("");
            let style = val.get("style").and_then(JsonVal::as_str).unwrap_or("gold");
            let tags: Vec<String> = val
                .get("tags")
                .and_then(JsonVal::as_arr)
                .map(|arr| {
                    arr.iter()
                        .filter_map(JsonVal::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            apply_rule(source, rule_name, where_expr, style, actor, &tags)
        }
        "appendRefToChain" => {
            let chain_name = val.get("chainName").and_then(JsonVal::as_str).unwrap_or("");
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            append_ref_to_chain(source, chain_name, ref_str, actor)
        }
        "applyDiagnosticFix" => {
            let code = val.get("code").and_then(JsonVal::as_str).unwrap_or("");
            let line_num = val
                .get("line")
                .and_then(JsonVal::as_i64)
                .unwrap_or(1)
                .max(1) as usize;
            let default_actor = val
                .get("defaultActor")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.is_empty())
                .unwrap_or(actor);
            let date = val.get("date").and_then(JsonVal::as_str);
            apply_diagnostic_fix_dated(source, code, line_num, default_actor, date)
        }
        "updateHumanHeaderActor" => update_human_header_actor(source, actor),
        "updateDocumentTitle" => {
            let title = val.get("title").and_then(JsonVal::as_str).unwrap_or("");
            update_document_title(source, title)
        }
        "sanitizeAuthorSlug" => {
            let raw_slug = val.get("raw").and_then(JsonVal::as_str).unwrap_or("");
            sanitize_author_slug(raw_slug)
        }
        "formatActor" => {
            let raw_actor = val
                .get("actor")
                .or_else(|| val.get("raw"))
                .and_then(JsonVal::as_str)
                .unwrap_or("");
            format_actor(raw_actor).into_owned()
        }
        "extractScopedScript" => {
            let scope_kind = val
                .get("scopeKind")
                .and_then(JsonVal::as_str)
                .unwrap_or("chapter");
            let scope_ref = val.get("scopeRef").and_then(JsonVal::as_str).unwrap_or("");
            let active_tr = val
                .get("activeTranslation")
                .and_then(JsonVal::as_str)
                .unwrap_or("BSB");
            let include_header = val
                .get("includeHeader")
                .and_then(JsonVal::as_bool)
                .unwrap_or(false);
            let include_chains = val
                .get("includeChainsAndRules")
                .and_then(JsonVal::as_bool)
                .unwrap_or(false);
            if include_header && !scope_kind.eq_ignore_ascii_case("query") {
                extract_scoped_fast(source, scope_kind, scope_ref, true, include_chains).to_json()
            } else {
                extract_scoped_script_with_corpus(source, scope_kind, scope_ref, active_tr, corpus)
                    .to_json()
            }
        }
        "firstChapterInSource" => {
            let current_book = val
                .get("currentBook")
                .and_then(JsonVal::as_str)
                .unwrap_or("");
            first_chapter_in_source(source, current_book)
        }
        "layerScopeIndex" => LeafSpanIndex::build(source.to_string()).scope_index_json(),
        "composeActiveRawScript" => {
            let scope_kind = val
                .get("scopeKind")
                .and_then(JsonVal::as_str)
                .unwrap_or("all");
            let scope_ref = val.get("scopeRef").and_then(JsonVal::as_str).unwrap_or("");
            let active_tr = val
                .get("activeTranslation")
                .and_then(JsonVal::as_str)
                .unwrap_or("BSB");
            let order_mode = match val.get("order").and_then(JsonVal::as_str) {
                Some("canonical") => OrderMode::Canonical,
                Some("chronological") => OrderMode::Chronological,
                _ => OrderMode::Recent,
            };
            let mut files = Vec::new();
            if let Some(arr) = val.get("files").and_then(JsonVal::as_arr) {
                for item in arr {
                    let name = item
                        .get("name")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("study.leaf")
                        .to_string();
                    let src = item
                        .get("source")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("")
                        .to_string();
                    files.push(LeafSourceFile { name, source: src });
                }
            }
            compose_active_raw_script_with_corpus(
                &files,
                scope_kind,
                scope_ref,
                active_tr,
                order_mode,
                corpus,
            )
            .to_json()
        }
        "spliceScopedScript" => {
            let scope_kind = val
                .get("scopeKind")
                .and_then(JsonVal::as_str)
                .unwrap_or("chapter");
            let scope_ref = val.get("scopeRef").and_then(JsonVal::as_str).unwrap_or("");
            let edited = val.get("editedText").and_then(JsonVal::as_str).unwrap_or("");
            let active_tr = val
                .get("activeTranslation")
                .and_then(JsonVal::as_str)
                .unwrap_or("BSB");
            splice_scoped_script_with_corpus(
                source, scope_kind, scope_ref, edited, active_tr, corpus,
            )
        }
        "formatScopedScript" => {
            let slice_text = val.get("sliceText").and_then(JsonVal::as_str).unwrap_or("");
            let mode_str = val.get("mode").and_then(JsonVal::as_str).unwrap_or("recent");
            let mode = OrderMode::parse(mode_str).unwrap_or(OrderMode::Recent);
            format_scoped_slice(source, slice_text, mode).to_json()
        }
        "recentAnchor" => recent_anchor(source).to_json(),
        "passageTouchHistory" => {
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            let doc = if let Some(d) = val.get("doc") {
                parsed_document_from_json(d)
            } else {
                parse_document(source)
            };
            touch_history_to_json(&passage_touch_history(&doc, ref_str))
        }
        "chainsContainingVerse" => {
            let ref_str = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
            let doc = if let Some(d) = val.get("doc") {
                parsed_document_from_json(d)
            } else {
                parse_document(source)
            };
            chain_hops_to_json(&chains_containing_verse(&doc, ref_str))
        }
        "sendArtifactToLeaf" => {
            let tags: Vec<String> = val
                .get("tags")
                .and_then(JsonVal::as_arr)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let apply_tags: Vec<String> = val
                .get("applyTags")
                .and_then(JsonVal::as_arr)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let req = SendArtifactRequest {
                kind: val.get("kind").and_then(JsonVal::as_str).unwrap_or("note"),
                ref_str: val.get("ref").and_then(JsonVal::as_str).unwrap_or(""),
                text: val.get("text").and_then(JsonVal::as_str),
                rule_name: val.get("ruleName").and_then(JsonVal::as_str),
                where_expr: val.get("whereExpr").and_then(JsonVal::as_str),
                apply_tags,
                to: val.get("to").and_then(JsonVal::as_str),
                bidirectional: val.get("bidirectional").and_then(JsonVal::as_bool).unwrap_or(false),
                rel: val.get("rel").and_then(JsonVal::as_str),
                style: val.get("style").and_then(JsonVal::as_str),
                quote: val.get("quote").and_then(JsonVal::as_str),
                tr: val.get("tr").and_then(JsonVal::as_str),
                tags,
                by: val.get("by").and_then(JsonVal::as_str),
                via: val.get("via").and_then(JsonVal::as_str),
                date: val.get("date").and_then(JsonVal::as_str),
                verified_by: val.get("verifiedBy").and_then(JsonVal::as_str),
                verified_date: val.get("verifiedDate").and_then(JsonVal::as_str),
                extra_meta: val
                    .get("extraMeta")
                    .and_then(JsonVal::as_arr)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default(),
                origin_file: val.get("originFile").and_then(JsonVal::as_str),
            };
            send_artifact_to_leaf(source, &req).to_json()
        }
        "applyStructuredOps" => {
            let today_iso = val
                .get("todayIso")
                .and_then(JsonVal::as_str)
                .unwrap_or("2026-01-01");
            let ops = val
                .get("ops")
                .and_then(JsonVal::as_arr)
                .unwrap_or(&[]);
            apply_structured_ops(source, ops, actor, today_iso).to_json()
        }
        "sliceForShare" => {
            let scope_kind = val
                .get("scopeKind")
                .and_then(JsonVal::as_str)
                .unwrap_or("full");
            let scope_ref = val
                .get("scopeRef")
                .and_then(JsonVal::as_str)
                .unwrap_or("");
            let title_override = val.get("titleOverride").and_then(JsonVal::as_str);
            let allow_empty = val
                .get("allowEmpty")
                .and_then(JsonVal::as_bool)
                .unwrap_or(false);
            slice_leaf_for_share(
                source,
                scope_kind,
                scope_ref,
                title_override,
                allow_empty,
                corpus,
            )
            .to_json()
        }
        "sliceSelectedArtifacts" => {
            let lines: Vec<usize> = val
                .get("lines")
                .and_then(JsonVal::as_arr)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_i64().filter(|&n| n > 0).map(|n| n as usize))
                        .collect()
                })
                .unwrap_or_default();
            let extra_tags: Vec<String> = val
                .get("extraTags")
                .and_then(JsonVal::as_arr)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            slice_selected_artifacts(source, &lines, &extra_tags)
        }
        "stageDraft" => {
            let text = val.get("text").and_then(JsonVal::as_str).unwrap_or("");
            let hint = val.get("hint").and_then(JsonVal::as_str);
            let date = val.get("date").and_then(JsonVal::as_str);
            let tags: Vec<String> = val
                .get("tags")
                .and_then(JsonVal::as_arr)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            stage_draft_dated(source, text, &tags, hint, actor, date)
        }
        _ => source.to_string(),
    }
}
