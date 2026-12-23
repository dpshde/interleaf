use super::refs::*;
use super::suggest::*;
use super::*;
use crate::refs::{human_ref_label, parse_ref, ref_in_scope};

/// Auto-indents accepted script completions when the current line sits at column 0
/// (`current_indent == 0`) but belongs indented inside an active block (`@REF`, `rule`,
/// `chain`, or an open multi-line `note:` body). Already-indented lines and top-level
/// directives (`@REF`, `rule`, `chain`, headers) are left untouched.
pub(super) fn auto_indent_script_result(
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

pub(super) fn complete_script_mode(req: &IntelliSenseRequest) -> IntelliSenseResult {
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

fn matches_convert_block_prefix(q: &str) -> bool {
    if q.is_empty() {
        return true;
    }
    let low = q.to_ascii_lowercase();
    ":::".starts_with(&low)
        || "::: convert".starts_with(&low)
        || "convert".starts_with(&low)
        || "draft".starts_with(&low)
}

fn convert_block_item(
    before_line: &str,
    line_start_u16: usize,
    cursor_u16: usize,
    indented_owner: Option<&str>,
    pad_from_prev: bool,
) -> IntelliSenseItem {
    let prev_nonempty = before_line
        .lines()
        .last()
        .is_some_and(|l| !l.trim().is_empty());
    let needs_blank = pad_from_prev && prev_nonempty;
    let (insert_text, caret_back, detail) = if let Some(anchor) = indented_owner {
        let text = if needs_blank {
            "\n  :::\n  \n  :::"
        } else {
            "  :::\n  \n  :::"
        };
        (
            text,
            6,
            format!("Draft notes or xrefs inside @{anchor} to convert offline"),
        )
    } else {
        let text = if needs_blank {
            "\n:::\n\n:::"
        } else {
            ":::\n\n:::"
        };
        (
            text,
            4,
            "Draft rough notes to convert offline into @REF entries".to_string(),
        )
    };
    IntelliSenseItem::new(
        "::: convert",
        insert_text,
        detail,
        "sigil",
        line_start_u16,
        cursor_u16,
    )
    .with_caret_back(caret_back)
    .with_chain(false)
}

/// Returns the trimmed line immediately preceding the current line (`""` if at BOF
/// or separated by a blank line).
fn immediate_prev_trimmed(before_line: &str) -> &str {
    if before_line.is_empty() {
        return "";
    }
    let without_nl = before_line.strip_suffix('\n').unwrap_or(before_line);
    let without_cr = without_nl.strip_suffix('\r').unwrap_or(without_nl);
    let prev_start = without_cr.rfind('\n').map(|i| i + 1).unwrap_or(0);
    without_cr[prev_start..].trim()
}

pub(super) fn complete_script_mode_inner(req: &IntelliSenseRequest) -> IntelliSenseResult {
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
    // 0. Completely silent inside fenced draft blocks (::: ... :::) so users can write
    //    arbitrary rough notes, markdown, or code with zero autocomplete interference.
    if blk.draft_fence.is_some()
        || (blk.open_note_indent.is_none() && crate::parser::draft_fence_open(line_prefix).is_some())
    {
        return IntelliSenseResult::empty();
    }
    let (partial_word, word_start_u16, word_end_u16) =
        partial_word_bounds(line_prefix, line_start_u16, cursor_u16);
    let current_indent = line_prefix.len() - line_prefix.trim_start().len();
    let is_indented = current_indent > 0;
    let ends_with_space = line_prefix.ends_with(' ') || line_prefix.ends_with('\t');
    let trimmed = line_prefix.trim_start();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    let prev_line_trimmed = immediate_prev_trimmed(before_line);
    let immediately_under_ref = line_prefix.is_empty()
        && line_suffix.trim().is_empty()
        && blk.active_anchor.is_some()
        && prev_line_trimmed.starts_with('@')
        && prev_line_trimmed.len() > 1;
    let immediately_under_rule = line_prefix.is_empty()
        && line_suffix.trim().is_empty()
        && blk.in_rule_block
        && !prev_line_trimmed.contains("->")
        && (prev_line_trimmed.starts_with("rule ") || prev_line_trimmed == "rule");
    let immediately_under_chain = line_prefix.is_empty()
        && line_suffix.trim().is_empty()
        && blk.in_chain_block
        && (prev_line_trimmed.starts_with("chain ") || prev_line_trimmed == "chain");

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
            search_query: None,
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
                    let (mut items, search_query) = suggest_refs_or_search(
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
                    let label = if search_query.is_some() {
                        "Search passage [[…]]"
                    } else {
                        "Inline link [[…]]"
                    };
                    return IntelliSenseResult {
                        context: "wikilink",
                        label: label.to_string(),
                        items,
                        search_query,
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
            let mut note_items = vec![IntelliSenseItem::new(
                "[[…]]",
                "[[]] ",
                "Link passage inside note",
                "sigil",
                cursor_u16,
                cursor_u16,
            )
            .with_caret_back(3)
            .with_chain(true)];
            if trimmed.is_empty() {
                note_items.push(convert_block_item(
                    before_line,
                    line_start_u16,
                    cursor_u16,
                    blk.active_anchor.as_deref(),
                    true,
                ));
            }
            return IntelliSenseResult {
                context: "note_body",
                label: "Note body".to_string(),
                items: note_items,
                search_query: None,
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
                let (mut items, search_query) = suggest_refs_or_search(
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
                let label = if search_query.is_some() {
                    "Search passage [[…]]"
                } else {
                    "Inline link [[…]]"
                };
                return IntelliSenseResult {
                    context: "wikilink",
                    label: label.to_string(),
                    items,
                    search_query,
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
                    search_query: None,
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
                search_query: None,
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
                        search_query: None,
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
            search_query: None,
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
            search_query: None,
        };
    }

    // 6. `entity = <word>`
    if let Some(raw_q) = match_entity_suffix(line_prefix) {
        let rep_start = cursor_u16 - raw_q.encode_utf16().count();
        return IntelliSenseResult {
            context: "entity",
            label: "Biblical entity".to_string(),
            items: suggest_entities(raw_q, rep_start, cursor_u16, &req.provider, false),
            search_query: None,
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
                    search_query: None,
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
                    search_query: None,
                };
            }
            if after_toks.first() == Some(&"tag") {
                let p = if ends_with_space { "#" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                return IntelliSenseResult {
                    context: "tag",
                    label: "Rule tag".to_string(),
                    items: suggest_tags(p, st, cursor_u16, None, doc_for_collect, &req.provider, true),
                    search_query: None,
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
                        search_query: None,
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
                        search_query: None,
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
                        search_query: None,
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
                ("text contains \"\"", "text contains \"\"", "Substring match on active translation", false),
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
                    search_query: None,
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
                search_query: None,
            };
        }
    }

    // 9. Top-level `@` passage anchor completion
    if !is_indented && trimmed.starts_with('@') {
        let after_at = &trimmed[1..];
        let rep_start = line_start_u16 + 1;
        // Progressive refs, pericopes, or Scripture search fallback
        let (items, search_query) = suggest_refs_or_search(
            after_at,
            rep_start,
            cursor_u16,
            RefMode::Anchor,
            req.current_chapter.as_deref(),
            &req.provider,
            false,
            line_suffix,
        );
        if !items.is_empty() || search_query.is_some() {
            // Avoid hijacking Enter on an already-complete `@BOOK.CH.V-V` range when manual is false and only exact echo matches
            if !req.manual
                && search_query.is_none()
                && items.len() == 1
                && items[0].label.eq_ignore_ascii_case(after_at.trim())
            {
                return IntelliSenseResult::empty();
            }
            let label = if search_query.is_some() {
                "Search passage @"
            } else {
                "Passage anchor @"
            };
            return IntelliSenseResult {
                context: "anchor",
                label: label.to_string(),
                items,
                search_query,
            };
        }
        return IntelliSenseResult::empty();
    }

    // 10. Chain hop completion (`GEN.3.15 -> ...`)
    if blk.in_chain_block && (is_indented || immediately_under_chain) {
        let after_arrow = if let Some(pos) = line_prefix.rfind("->") {
            &line_prefix[pos + 2..]
        } else {
            trimmed
        };
        let q = after_arrow.trim_start();
        let rep_start = cursor_u16 - q.encode_utf16().count();
        let (mut items, search_query) = suggest_refs_or_search(
            q,
            rep_start,
            cursor_u16,
            RefMode::Chain,
            req.current_chapter.as_deref(),
            &req.provider,
            false,
            line_suffix,
        );
        if immediately_under_chain {
            for item in &mut items {
                item.insert_text = format!("  {}", item.insert_text);
                item.caret_offset = item.caret_offset.saturating_add(2);
            }
        }
        if !items.is_empty() || search_query.is_some() {
            let label = if search_query.is_some() {
                "Search chain passage"
            } else {
                "Chain passage"
            };
            return IntelliSenseResult {
                context: "chain_hop",
                label: label.to_string(),
                items,
                search_query,
            };
        }
    }

    // 11. Cross-reference & inline `[[` wikilink triggers
    if let Some(wl_pos) = line_prefix.rfind("[[") {
        let after_wl = &line_prefix[wl_pos + 2..];
        if !after_wl.contains("]]") {
            let rep_start = line_start_u16 + byte_to_utf16(line_prefix, wl_pos + 2);
            let (items, search_query) = suggest_refs_or_search(
                after_wl,
                rep_start,
                cursor_u16,
                RefMode::Wikilink,
                req.current_chapter.as_deref(),
                &req.provider,
                false,
                line_suffix,
            );
            let label = if search_query.is_some() {
                "Search passage [[…]]"
            } else {
                "Inline link [[…]]"
            };
            return IntelliSenseResult {
                context: "wikilink",
                label: label.to_string(),
                items,
                search_query,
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
            // Support progressive refs and multi-word Scripture searches after `->` / `<->` / `,`
            if !q.contains('[') && !q.contains(']') && !q.contains("//") && q.len() <= 140 {
                let rep_start = cursor_u16 - q.encode_utf16().count();
                let (items, search_query) = suggest_refs_or_search(
                    q,
                    rep_start,
                    cursor_u16,
                    RefMode::Xref,
                    req.current_chapter.as_deref(),
                    &req.provider,
                    false,
                    line_suffix,
                );
                if !items.is_empty() || search_query.is_some() {
                    let label = if search_query.is_some() {
                        "Search cross-ref"
                    } else {
                        "Cross-reference"
                    };
                    return IntelliSenseResult {
                        context: "xref_target",
                        label: label.to_string(),
                        items,
                        search_query,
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
            search_query: None,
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
            search_query: None,
        };
    }

    // 13. Indented statements inside `@REF` or `rule` block
    let first_tok = tokens.first().copied().unwrap_or("");
    let lead = if ends_with_space || line_prefix.is_empty() { "" } else { " " };

    if (is_indented || matches!(first_tok, "where" | "mark" | "tag") || immediately_under_rule)
        && blk.in_rule_block
        && (tokens.is_empty() || (tokens.len() == 1 && !ends_with_space))
    {
        let q = if ends_with_space { "" } else { partial_word };
        let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
        let pad = if immediately_under_rule { "  " } else { "" };
        let items: Vec<IntelliSenseItem> = [
            ("where", "where ", "filter verses, notes, or marks (supports strongs = )", true),
            ("mark gold #", "mark gold #", "highlight matching verses with style + #tag", true),
            ("tag #", "tag #", "auto-tag matching notes or marks without adding a highlight", true),
        ]
        .iter()
        .filter(|(k, _, _, _)| matches_prefix(k, q))
        .map(|(k, ins, d, chain)| {
            IntelliSenseItem::new(*k, format!("{}{}", pad, ins), *d, "keyword", st, cursor_u16).with_chain(*chain)
        })
        .collect();
        return IntelliSenseResult {
            context: "rule_body",
            label: "Rule body".to_string(),
            items,
            search_query: None,
        };
    }

    if is_indented
        || matches!(first_tok, "mark" | "note" | "note:" | "xref" | "read")
        || immediately_under_ref
    {
        // 13a. Statement keyword position
        if tokens.is_empty() || (tokens.len() == 1 && !ends_with_space) {
            if blk.active_anchor.is_some() || is_indented {
                let q = if ends_with_space { "" } else { partial_word };
                let st = if ends_with_space { cursor_u16 } else { word_start_u16 };
                let pad = if immediately_under_ref { "  " } else { "" };
                let top_xref_hint = req.provider.xrefs.first().map(|x| {
                    format!("directed cross-reference (e.g. {} · {})", x.ref_str, human_ref_label(&x.ref_str))
                });
                let read_ins = format!("{}read {} ", pad, today);
                let candidates: [(&str, String, String, bool); 5] = [
                    ("mark", format!("{}mark ", pad), "mark <style> [\"phrase\"] [#tag]".to_string(), true),
                    (
                        "xref ->",
                        format!("{}xref -> ", pad),
                        top_xref_hint.unwrap_or_else(|| "directed cross-reference".to_string()),
                        true,
                    ),
                    ("xref <->", format!("{}xref <-> ", pad), "bidirectional cross-reference".to_string(), true),
                    ("note:", format!("{}note: [date {}]\n    ", pad, today), "study note (prose or - outline)".to_string(), false),
                    ("read", read_ins, "log date you read this passage".to_string(), false),
                ];
                let mut items: Vec<IntelliSenseItem> = candidates
                    .into_iter()
                    .filter(|(k, _, _, _)| matches_prefix(k, q))
                    .map(|(k, ins, d, chain)| {
                        IntelliSenseItem::new(k, ins, d, "keyword", st, cursor_u16).with_chain(chain)
                    })
                    .collect();
                if matches_convert_block_prefix(q) {
                    items.push(convert_block_item(
                        before_line,
                        line_start_u16,
                        cursor_u16,
                        blk.active_anchor.as_deref(),
                        false,
                    ));
                }
                if !items.is_empty() {
                    let label = match &blk.active_anchor {
                        Some(a) => format!("Inside @{}", a),
                        None => "Statement".to_string(),
                    };
                    return IntelliSenseResult {
                        context: "statement",
                        label,
                        items,
                        search_query: None,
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
                    search_query: None,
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
                        search_query: None,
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
                    search_query: None,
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
                                search_query: None,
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
                                    search_query: None,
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
                    search_query: None,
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
                    search_query: None,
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
                            search_query: None,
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
                    search_query: None,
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
                    search_query: None,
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
                search_query: None,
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
                            search_query: None,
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
                                    search_query: None,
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
                                    search_query: None,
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
                                    search_query: None,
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
                            search_query: None,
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
                                search_query: None,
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
                        search_query: None,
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
                            search_query: None,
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
                        search_query: None,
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
                search_query: None,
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
                && trimmed.as_bytes()[..4].eq_ignore_ascii_case(b"read")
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
                            search_query: None,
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
                                search_query: None,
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
                        search_query: None,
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
                        search_query: None,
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
                        search_query: None,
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
                        search_query: None,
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
            let me_wire = crate::parser::format_actor(me);
            top_cands.push((format!("by {}", me_wire), format!("by {}", me_wire), "keyword", "strict-blame document actor".to_string(), false));
            top_cands.push(("v11n eng".to_string(), "v11n eng".to_string(), "keyword", "canonical versification (eng — all 85 books)".to_string(), false));
        }

        if single_word_alpha || line_prefix.is_empty() {
            let mut inserted_convert = false;
            for (idx, (lbl, ins, kind, detail, chain)) in top_cands.into_iter().enumerate() {
                if matches_prefix(&lbl, q) {
                    items.push(
                        IntelliSenseItem::new(lbl, ins, detail, kind, word_start_u16, word_end_u16)
                            .with_chain(chain),
                    );
                }
                if idx == 0 && matches_convert_block_prefix(q) {
                    items.push(convert_block_item(before_line, line_start_u16, cursor_u16, None, false));
                    inserted_convert = true;
                }
            }
            if !inserted_convert && matches_convert_block_prefix(q) {
                items.push(convert_block_item(before_line, line_start_u16, cursor_u16, None, false));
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
                    search_query: None,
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
            search_query: None,
        };
    }

    IntelliSenseResult::empty()
}
