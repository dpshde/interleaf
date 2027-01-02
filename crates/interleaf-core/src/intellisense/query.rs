use super::refs::*;
use super::suggest::*;
use super::*;
use crate::refs::BOOKS;
use std::collections::HashSet;

pub(super) fn target_fields_for(target: &str) -> &'static [(&'static str, &'static str, &'static str)] {
    match target {
        "verses" => &[
            ("ref in", "ref in ", "limit to OT, NT, DC, book, chapter, or pericope"),
            ("contains \"\"", "contains \"\"", "case-insensitive substring or regex match"),
            ("word =", "word = ", "whole-word or wildcard match (e.g. word = faith*)"),
            ("strongs =", "strongs = ", "filter by Strong's code (G5485, H2617…)"),
            ("entity =", "entity = ", "filter by biblical person or place"),
            ("has", "has ", "filter by study state (note | question | mark | xref | read | no …)"),
            ("testament =", "testament = ", "OT | NT | DC"),
            ("section =", "section = ", "Torah | Wisdom | Prophets | Gospels | Epistles"),
        ],
        "chapters" => &[
            ("ref in", "ref in ", "limit to OT, NT, DC, or a specific book"),
            ("has", "has ", "filter chapters (read | note | question | mark | xref | no …)"),
            ("testament =", "testament = ", "OT | NT | DC"),
            ("section =", "section = ", "Torah | Wisdom | Prophets | Gospels | Epistles"),
        ],
        "xrefs" => &[
            ("ref in", "ref in ", "cross-references touching a scope"),
            ("NT -> OT", "NT -> OT ", "New Testament links pointing to Old Testament"),
            ("rel =", "rel = ", "quotes | alludes | fulfills | parallel | contrasts"),
            ("by =", "by = ", "filter by author (human:*, source:tsk, ai:*)"),
            ("via =", "via = ", "filter by mediating tool or AI (tool:convert, ai:*, none)"),
            ("verified =", "verified = ", "filter verification state (none | human:*)"),
            ("trusted =", "trusted = ", "true | false"),
            ("bidirectional =", "bidirectional = ", "true | false"),
            ("tag =", "tag = #", "filter by #tag"),
        ],
        "marks" => &[
            ("ref in", "ref in ", "limit to book, chapter, or testament"),
            ("style =", "style = ", "gold | blue | green | pink | purple | orange | underline | none"),
            ("tag =", "tag = #", "filter by #tag"),
            ("by =", "by = ", "filter by author"),
            ("via =", "via = ", "filter by mediating tool or AI (tool:convert, none)"),
            ("contains \"\"", "contains \"\"", "match highlighted phrase or verse text"),
            ("tr =", "tr = ", "filter by translation tag (BSB, KJV, ESV…)"),
            ("date >=", "date >= ", "filter by ISO date"),
            ("has", "has ", "quote | tag | date | tr | no …"),
        ],
        "notes" => &[
            ("ref in", "ref in ", "limit to book, chapter, or testament"),
            ("tag =", "tag = #", "filter by #tag"),
            ("contains \"\"", "contains \"\"", "search note body text"),
            ("links in", "links in ", "notes referencing a passage via [[REF]]"),
            ("by =", "by = ", "filter by author"),
            ("via =", "via = ", "filter by mediating tool or AI (tool:convert, none)"),
            ("date >=", "date >= ", "filter by ISO date"),
            ("has", "has ", "question | tag | date | no …"),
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
            ("via =", "via = ", "filter by mediating tool or AI (tool:convert, none)"),
            ("verified =", "verified = ", "none | human:*"),
            ("trusted =", "trusted = ", "true | false"),
            ("contains \"\"", "contains \"\"", "search text or note content"),
            ("date >=", "date >= ", "filter by ISO date"),
            ("has", "has ", "note | question | mark | xref | read | tag | no …"),
        ],
    }
}

pub(super) fn suggest_scope_list(
    raw_val: &str,
    replace_start: usize,
    cursor: usize,
    provider: &IntelliSenseProvider,
    include_wildcard: bool,
) -> Vec<IntelliSenseItem> {
    let q = raw_val.trim_start_matches('"').to_ascii_lowercase();
    if raw_val.contains('.') || raw_val.contains(':') || raw_val.chars().any(|c| c.is_ascii_digit()) {
        let prog = suggest_refs(raw_val, replace_start, cursor, RefMode::Scope, None, provider, true, "", None);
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

pub(super) fn find_last_clause_prefix(before: &str) -> Option<&str> {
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

pub(super) fn complete_query_mode(req: &IntelliSenseRequest) -> IntelliSenseResult {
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
            search_query: None,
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
                search_query: None,
            };
        }
        let mut hits = suggest_refs(raw_ref, 1, cursor_u16, RefMode::Anchor, None, &req.provider, false, "", None);
        for h in &mut hits {
            h.label = format!("@{}", h.label);
        }
        return IntelliSenseResult {
            context: "query_anchor",
            label: "Passage @".to_string(),
            items: hits,
            search_query: None,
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
            search_query: None,
        };
    }

    // Must start with a valid QL target — or an unambiguous targetless QL clause (`ref in `,
    // `strongs = `, `NT -> `, `has no `, `where `, `by = `, etc.) which delegates via a virtual
    // `artifacts where ` prefix with exact UTF-16 offset rebasing.
    let leading_ws = before.len() - before.trim_start().len();
    let trimmed_before = &before[leading_ws..];
    let first_word = trimmed_before.split_whitespace().next().unwrap_or("");
    let raw_target = first_word.to_ascii_lowercase();
    let target = if raw_target == "all" {
        "artifacts".to_string()
    } else {
        raw_target
    };
    if !matches!(
        target.as_str(),
        "artifacts" | "marks" | "xrefs" | "notes" | "reads" | "verses" | "chapters" | "chains"
    ) {
        if let Some(virtual_prefix) = targetless_virtual_prefix(trimmed_before) {
            let leading_ws_u16 = before[..leading_ws].encode_utf16().count();
            let prefix_u16 = virtual_prefix.encode_utf16().count();
            let mut v_text = String::with_capacity(virtual_prefix.len() + query.len());
            v_text.push_str(virtual_prefix);
            v_text.push_str(&query[leading_ws..]);
            let mut v_req = req.clone();
            v_req.text = v_text;
            v_req.cursor_utf16 = prefix_u16 + cursor_u16.saturating_sub(leading_ws_u16);
            let mut v_res = complete_query_mode(&v_req);
            for item in &mut v_res.items {
                item.replace_start = item.replace_start.saturating_sub(prefix_u16) + leading_ws_u16;
                item.replace_end = item.replace_end.saturating_sub(prefix_u16) + leading_ws_u16;
                item.caret_offset = item.caret_offset.saturating_sub(prefix_u16) + leading_ws_u16;
            }
            return v_res;
        }
        return IntelliSenseResult::empty();
    }
    let after_target = &trimmed_before[first_word.len()..];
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
                let target_end_u16 = before[..leading_ws + first_word.len()].encode_utf16().count();
                return IntelliSenseResult {
                    context: "query_scope",
                    label: "Passage scope".to_string(),
                    items: vec![IntelliSenseItem::new(
                        format!("where ref in {}", parsed.canonical),
                        format!(" where ref in {} ", parsed.canonical),
                        format!("{} · grab-bcv", human_ref_label(&parsed.canonical)),
                        "ref",
                        target_end_u16,
                        cursor_u16,
                    )
                    .with_chain(false)],
                    search_query: None,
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
            search_query: None,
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
                    search_query: None,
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
            search_query: None,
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
                    search_query: None,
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
            search_query: None,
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
                    search_query: None,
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
            search_query: None,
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
                            search_query: None,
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
                search_query: None,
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
                        search_query: None,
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
                            search_query: None,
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
                "via" => [
                    ("tool:convert", "converted from ::: draft block"),
                    ("tool:capture", "captured via Interleaf Capture"),
                    ("ai:*", "mediated by any AI model"),
                    ("source:*", "mediated by a curated source"),
                    ("none", "no mediation (direct entry)"),
                ]
                .iter()
                .filter(|(k, _)| k.to_ascii_lowercase().contains(&q))
                .map(|(k, d)| {
                    IntelliSenseItem::new(*k, format!("{} ", k), *d, "actor", rep_start, cursor_u16)
                        .with_chain(false)
                })
                .collect(),
                "verified" => {
                    let me = if req.active_actor.is_empty() {
                        "human:reader".to_string()
                    } else {
                        crate::parser::format_actor(&req.active_actor).into_owned()
                    };
                    [
                        ("none".to_string(), "unverified items".to_string()),
                        (me.clone(), format!("verified by {}", me)),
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
                    search_query: None,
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
                    search_query: None,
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
                    search_query: None,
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
                    search_query: None,
                };
            }

            // 5. Operator position immediately after `<known-field> `
            if is_known_field {
                let f = tok.to_ascii_lowercase();
                let ops: Vec<(&str, &str, &str, bool)> = if matches!(f.as_str(), "ref" | "from" | "to" | "links") {
                    vec![
                        ("in", "in ", "inside book, chapter, testament, or pericope", true),
                        ("not in", "not in ", "outside scope", true),
                        ("=", "= ", "exact canonical reference", true),
                    ]
                } else if f.starts_with("text") {
                    vec![
                        ("contains \"\"", "contains \"\"", "case-insensitive substring match", false),
                        ("~ //i", "~ //i", "regex match", false),
                    ]
                } else if f.starts_with("word") {
                    vec![
                        ("=", "= ", "whole-word or prefix* match", true),
                        ("in ()", "in ()", "match any word in list", false),
                        ("!=", "!= ", "exclude whole word", true),
                    ]
                } else if f == "date" {
                    vec![
                        ("=", "= ", "exact date, year (2026), or wildcard (2026-*)", true),
                        (">=", ">= ", "on or after ISO date", true),
                        ("<=", "<= ", "on or before ISO date", true),
                        ("!=", "!= ", "not on date", true),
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
                    search_query: None,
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
                search_query: None,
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
                        format!("contains \"{}\"", raw_val),
                        format!("contains \"{}\" ", raw_val),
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
                        search_query: None,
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
                    search_query: None,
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
                    search_query: None,
                };
            }
        }
    }

    IntelliSenseResult::empty()
}

pub(super) fn parse_field_op_val_tail(clause: &str) -> Option<(String, String, &str)> {
    // Parse `<field> (=|!=|~|in|>=|<=|>|<) <rawVal>` where rawVal has no whitespace or parens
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
    } else if let Some(r) = rest.strip_prefix(">=") {
        (">=", r)
    } else if let Some(r) = rest.strip_prefix("<=") {
        ("<=", r)
    } else if let Some(r) = rest.strip_prefix('=') {
        ("=", r)
    } else if let Some(r) = rest.strip_prefix('~') {
        ("~", r)
    } else if let Some(r) = rest.strip_prefix('>') {
        (">", r)
    } else if let Some(r) = rest.strip_prefix('<') {
        ("<", r)
    } else if rest.as_bytes().get(..2).is_some_and(|b| b.eq_ignore_ascii_case(b"in"))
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

fn targetless_virtual_prefix(trimmed_before: &str) -> Option<&'static str> {
    let low = trimmed_before.to_ascii_lowercase();
    if low.starts_with("where ") {
        return Some("artifacts ");
    }
    if low.starts_with("->") || low.starts_with("<->") || low.starts_with("--")
        || trimmed_before.contains("->")
        || trimmed_before.contains("--")
    {
        return Some("xrefs where ");
    }
    if let Some(after_has) = low
        .strip_prefix("not has ")
        .or_else(|| low.strip_prefix("has "))
    {
        let a = after_has.trim_start();
        if a.is_empty()
            || a.starts_with('(')
            || a == "no"
            || a.starts_with("no ")
            || HAS_VALUES.iter().any(|(k, _)| k.starts_with(a) || a.starts_with(k))
        {
            return Some("artifacts where ");
        }
        return None;
    }
    if low.starts_with("contains \"") || low.starts_with("not contains \"") {
        return Some("verses where ");
    }
    // Check `<known-field>` followed by explicit operator or unambiguous field + space
    let mut f_end = 0usize;
    let bytes = low.as_bytes();
    while f_end < bytes.len()
        && (bytes[f_end].is_ascii_alphanumeric()
            || matches!(bytes[f_end], b'_' | b'-' | b'[' | b']'))
    {
        f_end += 1;
    }
    if f_end == 0 {
        return None;
    }
    let field = &low[..f_end];
    let is_known = ALL_QUERY_FIELDS.iter().any(|f| f.eq_ignore_ascii_case(field))
        || field.starts_with("text[")
        || field.starts_with("word[");
    if !is_known {
        return None;
    }
    let after = &low[f_end..];
    let after_trim = after.trim_start();
    let has_explicit_op = after_trim.starts_with('=')
        || after_trim.starts_with("!=")
        || after_trim.starts_with('~')
        || after_trim.starts_with("!~")
        || after_trim.starts_with("<=")
        || after_trim.starts_with(">=")
        || after_trim.starts_with('<')
        || after_trim.starts_with('>')
        || after_trim == "in"
        || after_trim.starts_with("in ")
        || after_trim.starts_with("not in")
        || after_trim.starts_with("contains ")
        || after_trim.starts_with("not contains ");
    let is_unambiguous_field_space = !after.is_empty()
        && after.starts_with(char::is_whitespace)
        && matches!(
            field,
            "ref" | "strongs" | "verified" | "trusted" | "bidirectional" | "testament"
        );
    if has_explicit_op || is_unambiguous_field_space || field.starts_with("text[") || field.starts_with("word[") {
        let target_prefix = if field == "strongs" || field == "entity" || field.starts_with("text") || field.starts_with("word") {
            "verses where "
        } else if matches!(field, "from" | "to" | "rel" | "bidirectional") {
            "xrefs where "
        } else if field == "style" {
            "marks where "
        } else if field == "plan" {
            "reads where "
        } else {
            "artifacts where "
        };
        return Some(target_prefix);
    }
    None
}
