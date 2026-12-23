use super::*;
use std::collections::HashSet;

pub(super) fn suggest_tags(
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

pub(super) fn suggest_entities(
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

pub(super) fn suggest_plans(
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

pub(super) fn suggest_strongs(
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

pub(super) fn suggest_styles(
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

pub(super) fn suggest_rels(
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

pub(super) fn suggest_actors(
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
        "human:reader".to_string()
    } else {
        crate::parser::format_actor(active_actor).into_owned()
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
        push_cand(me.clone(), "active author");
        for a in &provider.actors {
            push_cand(crate::parser::format_actor(a).into_owned(), "strict-blame actor");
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

pub(super) fn suggest_verse_phrases(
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

pub(super) fn close_wikilink_item(cursor: usize, line_suffix: &str) -> IntelliSenseItem {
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

pub(super) fn suggest_metadata_bracket(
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
                search_query: None,
            };
        }
        return IntelliSenseResult {
            context: "metadata",
            label: "Metadata […]".to_string(),
            items: vec![
                IntelliSenseItem::new(",", ", ", "Another metadata field", "operator", cursor_u16, cursor_u16),
                close_br_item(),
            ],
            search_query: None,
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
                search_query: None,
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
            search_query: None,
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
                search_query: None,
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
                search_query: None,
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
                search_query: None,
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
            search_query: None,
        };
    }

    IntelliSenseResult {
        context: "metadata",
        label: "Metadata […]".to_string(),
        items: vec![
            IntelliSenseItem::new(",", ", ", "Add metadata field", "operator", cursor_u16, cursor_u16),
            close_br_item(),
        ],
        search_query: None,
    }
}

/// Checks for Strong's completion at end of `before`:
/// `strongs = <q>`, `strongs != <q>`, `strongs in (..., <q>`, `strongs not in (..., <q>`
pub(super) fn match_strongs_suffix(before: &str) -> Option<&str> {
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

pub(super) fn match_entity_suffix(before: &str) -> Option<&str> {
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

pub(super) fn is_word_boundary_before(s: &str, idx: usize) -> bool {
    idx == 0 || !s.as_bytes()[idx - 1].is_ascii_alphanumeric()
}

pub(super) fn starts_with_top_level_directive(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with(":::")
        || t.starts_with("rule ")
        || t.starts_with("chain ")
        || t.starts_with("title ")
        || t.starts_with("by ")
        || t.starts_with("v11n ")
        || t.starts_with("date ")
}
