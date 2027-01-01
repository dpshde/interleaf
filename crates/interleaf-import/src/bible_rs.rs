//! Zero-dependency importer for `michaelshimeles/bible` (`bible-rs` / Simply My Bible)
//! study exports:
//!
//! - **JSON exports** (`app: "bible-rs"`, format v1 & v2): highlights (6 colors + char-offset
//!   phrase quotes), notes (including sync conflict copies tagged `#conflict`), bookmarks (with
//!   labels), chapter reading history, and ticked built-in + custom reading plans. Format v2
//!   `deleted` tombstones are ignored (matching `bible-rs`'s own `MergeMode::Import`).
//! - **Markdown exports** (`# Bible study notes` / `Exported from Bible on YYYY-MM-DD · verse text: <TR>`):
//!   bookmarks, highlights (whole-verse & `…excerpt…` phrase marks), notes (stripping the
//!   embedded `> verse text` blockquote), and reading history.

use crate::{
    add_days_iso, extract_inline_tags, iso_date_from_ms, iso_date_from_secs, map_color_to_style,
    normalize_date, normalize_external_ref, normalize_tr_code, RawEntry,
};
use interleaf_core::json::{parse_json, JsonVal};
use interleaf_core::refs::{parse_ref, BOOKS};
use std::collections::{BTreeMap, BTreeSet};

/// Detects a `bible-rs` JSON export (`{ "app": "bible-rs", ... }`) at brace depth 1 without
/// false-matching arbitrary JSON that mentions `"bible-rs"` inside a note body.
pub(crate) fn looks_like_bible_rs_json(content: &str) -> bool {
    let bytes = content.trim_start_matches('\u{feff}').trim_start().as_bytes();
    if bytes.first() != Some(&b'{') {
        return false;
    }
    let mut i = 0usize;
    let mut depth = 0usize;
    let mut in_str = false;
    let mut escaped = false;

    while i < bytes.len() {
        let b = bytes[i];
        if in_str {
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_str = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'{' | b'[' => {
                depth += 1;
                i += 1;
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'"' => {
                if depth == 1 && bytes[i..].starts_with(b"\"app\"") {
                    let mut j = i + 5;
                    while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                        j += 1;
                    }
                    if j < bytes.len() && bytes[j] == b':' {
                        j += 1;
                        while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                            j += 1;
                        }
                        if bytes[j..].starts_with(b"\"bible-rs\"") {
                            return true;
                        }
                    }
                }
                in_str = true;
                i += 1;
            }
            _ => i += 1,
        }
    }
    false
}

/// Detects a `bible-rs` Markdown export (`# Bible study notes` +
/// `Exported from Bible on YYYY-MM-DD · verse text: <TR>`).
pub(crate) fn looks_like_bible_rs_markdown(content: &str) -> bool {
    let mut saw_title = false;
    for raw_line in content.lines().take(12) {
        let line = raw_line.trim_start_matches('\u{feff}').trim();
        if line == "# Bible study notes" {
            saw_title = true;
            continue;
        }
        if line.starts_with("Exported from Bible on ") && line.contains("verse text:") {
            return true;
        }
        if saw_title && line.starts_with("Exported from Bible on ") {
            return true;
        }
    }
    false
}

pub(crate) fn import_bible_rs(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize) {
    let trimmed = content.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with('{') {
        import_bible_rs_json(trimmed, default_style, default_tr, warnings)
    } else {
        import_bible_rs_markdown(trimmed, default_style, default_tr, warnings)
    }
}

struct WholeHl {
    book: String,
    chapter: u16,
    verse: u16,
    style: String,
    date: Option<String>,
}

fn push_collapsed_whole_highlights(
    mut whole_hls: Vec<WholeHl>,
    tr: Option<&str>,
    entries: &mut Vec<RawEntry>,
) {
    interleaf_core::sort::sort_by(&mut whole_hls[..], |a, b| {
        a.book
            .cmp(&b.book)
            .then_with(|| a.chapter.cmp(&b.chapter))
            .then_with(|| a.verse.cmp(&b.verse))
            .then_with(|| a.style.cmp(&b.style))
            .then_with(|| a.date.cmp(&b.date))
    });
    whole_hls.dedup_by(|a, b| {
        a.book == b.book
            && a.chapter == b.chapter
            && a.verse == b.verse
            && a.style == b.style
            && a.date == b.date
    });

    let mut idx = 0usize;
    while idx < whole_hls.len() {
        let first = &whole_hls[idx];
        let mut last_v = first.verse;
        while idx + 1 < whole_hls.len()
            && whole_hls[idx + 1].book == first.book
            && whole_hls[idx + 1].chapter == first.chapter
            && whole_hls[idx + 1].verse == last_v + 1
            && whole_hls[idx + 1].style == first.style
            && whole_hls[idx + 1].date == first.date
        {
            idx += 1;
            last_v = whole_hls[idx].verse;
        }
        let ref_str = if first.verse == last_v {
            format!("{}.{}.{}", first.book, first.chapter, first.verse)
        } else {
            format!("{}.{}.{}-{}", first.book, first.chapter, first.verse, last_v)
        };
        entries.push(RawEntry {
            ref_str,
            kind: "mark",
            style: Some(first.style.clone()),
            quote: None,
            text: None,
            to: None,
            bidirectional: false,
            rel: None,
            date: first.date.clone(),
            plan: None,
            tr: tr.map(str::to_string),
            tags: Vec::new(),
            by: None,
            ..Default::default()
        });
        idx += 1;
    }
}

fn resolve_export_verse_ref(item: &JsonVal) -> Option<String> {
    if let (Some(book), Some(ch), Some(vs)) = (
        item.get("book").and_then(JsonVal::as_str),
        item.get("chapter").and_then(JsonVal::as_i64),
        item.get("verse").and_then(JsonVal::as_i64),
    ) {
        if ch > 0 && vs > 0 {
            let cand = format!("{book}.{ch}.{vs}");
            if let Some(p) = parse_ref(&cand) {
                return Some(p.canonical);
            }
        }
    }
    item.get("reference")
        .and_then(JsonVal::as_str)
        .and_then(normalize_external_ref)
        .map(|(r, _)| r)
}

fn slice_char_range(text: &str, start: usize, end: Option<usize>) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() || start >= chars.len() {
        return None;
    }
    let hi = end.map_or(chars.len(), |e| e.min(chars.len()));
    if start >= hi {
        return None;
    }
    let slice: String = chars[start..hi].iter().collect();
    let trimmed = slice.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn book_chapter_refs(book_indices: impl IntoIterator<Item = usize>) -> Vec<String> {
    let mut out = Vec::new();
    for bi in book_indices {
        if let Some(book) = BOOKS.get(bi) {
            for ch in 1..=book.chapters {
                out.push(format!("{}.{}", book.code, ch));
            }
        }
    }
    out
}

fn spread_chapters(chapters: &[String], days: usize) -> Vec<Vec<String>> {
    let n = chapters.len();
    (0..days)
        .map(|d| chapters[d * n / days..(d + 1) * n / days].to_vec())
        .collect()
}

fn stream_chapters(parts: &[Vec<String>], days: usize) -> Vec<Vec<String>> {
    let spread: Vec<Vec<Vec<String>>> = parts.iter().map(|p| spread_chapters(p, days)).collect();
    (0..days)
        .map(|d| spread.iter().flat_map(|s| s[d].iter().cloned()).collect())
        .collect()
}

/// Resolves the 7 built-in reading plans from `michaelshimeles/bible` (`crates/core/src/plans.rs`)
/// using Interleaf's single-source-of-truth `BOOKS[..66]` catalog.
fn builtin_plan(id: &str) -> Option<(&'static str, Vec<Vec<String>>)> {
    const PSALMS: usize = 18;
    const PROVERBS: usize = 19;
    const MATTHEW: usize = 39;
    const JOHN: usize = 42;

    match id {
        "gospels-30" => Some(("Gospels in 30 Days", spread_chapters(&book_chapter_refs(MATTHEW..=JOHN), 30))),
        "year-streams" => {
            let ot_without_psalms = book_chapter_refs((0..MATTHEW).filter(|&b| b != PSALMS));
            let nt = book_chapter_refs(MATTHEW..66);
            let psalms = book_chapter_refs([PSALMS]);
            let mut nt_twice = Vec::with_capacity(nt.len() * 2);
            nt_twice.extend(nt.iter().cloned());
            nt_twice.extend(nt);
            let mut ps_twice = Vec::with_capacity(psalms.len() * 2);
            ps_twice.extend(psalms.iter().cloned());
            ps_twice.extend(psalms);
            Some((
                "Through the Bible in a Year",
                stream_chapters(&[ot_without_psalms, nt_twice, ps_twice], 365),
            ))
        }
        "nt-90" => Some(("New Testament in 90 Days", spread_chapters(&book_chapter_refs(MATTHEW..66), 90))),
        "psalms-proverbs" => {
            let days = (1..=31u16)
                .map(|d| {
                    let mut day: Vec<String> = (0..5u16)
                        .map(|k| d + 30 * k)
                        .filter(|&n| n <= 150)
                        .map(|n| format!("PSA.{n}"))
                        .collect();
                    if let Some(pro) = BOOKS.get(PROVERBS) {
                        day.push(format!("{}.{d}", pro.code));
                    }
                    day
                })
                .collect();
            Some(("Psalms & Proverbs", days))
        }
        "bible-year" => Some(("Bible in a Year", spread_chapters(&book_chapter_refs(0..66), 365))),
        "sermon-mount" => Some((
            "Sermon on the Mount",
            vec![
                vec!["MAT.5.1-16".into()],
                vec!["MAT.5.17-32".into()],
                vec!["MAT.5.33-48".into()],
                vec!["MAT.6.1-18".into()],
                vec!["MAT.6.19-34".into()],
                vec!["MAT.7.1-14".into()],
                vec!["MAT.7.15-29".into()],
            ],
        )),
        "john-21" => Some(("Gospel of John", spread_chapters(&book_chapter_refs([JOHN]), 21))),
        _ => None,
    }
}

fn parse_passage_ref(val: &JsonVal) -> Option<String> {
    let book = val.get("book").and_then(JsonVal::as_str)?;
    let chapter = val.get("chapter").and_then(JsonVal::as_i64)?;
    if chapter <= 0 {
        return None;
    }
    let cand = if let Some(vs) = val.get("verses").and_then(JsonVal::as_arr) {
        if vs.len() == 2 {
            if let (Some(a), Some(b)) = (vs[0].as_i64(), vs[1].as_i64()) {
                if a > 0 && b > 0 {
                    let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
                    if lo == hi {
                        format!("{book}.{chapter}.{lo}")
                    } else {
                        format!("{book}.{chapter}.{lo}-{hi}")
                    }
                } else {
                    format!("{book}.{chapter}")
                }
            } else {
                format!("{book}.{chapter}")
            }
        } else {
            format!("{book}.{chapter}")
        }
    } else {
        format!("{book}.{chapter}")
    };
    parse_ref(&cand).map(|p| p.canonical)
}

fn import_bible_rs_json(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize) {
    let root = match parse_json(content) {
        Ok(v) => v,
        Err(e) => {
            warnings.push(format!("Invalid bible-rs JSON: {e}"));
            return (Vec::new(), 1);
        }
    };

    if let Some(app) = root.get("app").and_then(JsonVal::as_str) {
        if app != "bible-rs" {
            warnings.push(format!("Expected bible-rs export (\"app\": \"bible-rs\"), found \"{app}\"."));
        }
    }

    let doc_tr = normalize_tr_code(root.get("translation").and_then(JsonVal::as_str));
    let phrase_tr = default_tr.map(str::to_string).or_else(|| doc_tr.clone());
    let mut entries = Vec::new();
    let mut skipped = 0usize;

    // 1. Highlights (whole-verse highlights collapsed into contiguous ranges; partial-verse highlights preserve phrase quotes)
    let mut whole_hls: Vec<WholeHl> = Vec::new();
    if let Some(arr) = root.get("highlights").and_then(JsonVal::as_arr) {
        for item in arr {
            let Some(canon_ref) = resolve_export_verse_ref(item) else {
                skipped += 1;
                continue;
            };
            let style = map_color_to_style(
                item.get("color").and_then(JsonVal::as_str),
                default_style,
            );
            let date = normalize_date(item.get("edited").and_then(JsonVal::as_str))
                .or_else(|| normalize_date(item.get("created").and_then(JsonVal::as_str)))
                .or_else(|| item.get("updated_ms").and_then(JsonVal::as_i64).and_then(iso_date_from_ms));

            let start = item
                .get("start")
                .and_then(JsonVal::as_i64)
                .unwrap_or(0)
                .max(0) as usize;
            let end = item
                .get("end")
                .and_then(JsonVal::as_i64)
                .filter(|&e| e >= 0)
                .map(|e| e as usize);
            let explicit_quote = item
                .get("quote")
                .and_then(JsonVal::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            let is_whole = start == 0 && end.is_none() && explicit_quote.is_none();
            if is_whole {
                if let Some(p) = parse_ref(&canon_ref) {
                    if let (Some(ch), Some(vs)) = (p.chapter, p.verse_start) {
                        if p.end_chapter.is_none_or(|ec| ec == ch) && p.verse_end.is_none_or(|ve| ve == vs) {
                            whole_hls.push(WholeHl {
                                book: p.book,
                                chapter: ch,
                                verse: vs,
                                style,
                                date,
                            });
                            continue;
                        }
                    }
                }
                entries.push(RawEntry {
                    ref_str: canon_ref,
                    kind: "mark",
                    style: Some(style),
                    date,
                    tr: default_tr.map(str::to_string),
                    ..Default::default()
                });
            } else {
                let recovered_quote = explicit_quote.or_else(|| {
                    item.get("text")
                        .and_then(JsonVal::as_str)
                        .and_then(|t| slice_char_range(t, start, end))
                });
                let tr = if recovered_quote.is_some() {
                    phrase_tr.clone()
                } else {
                    default_tr.map(str::to_string)
                };
                entries.push(RawEntry {
                    ref_str: canon_ref,
                    kind: "mark",
                    style: Some(style),
                    quote: recovered_quote,
                    date,
                    tr,
                    ..Default::default()
                });
            }
        }
    }
    push_collapsed_whole_highlights(whole_hls, default_tr, &mut entries);

    // 2. Notes (strictly read `note` field, never embedded verse `text`; preserve sync `conflicts`)
    let mut conflict_copies = 0usize;
    if let Some(arr) = root.get("notes").and_then(JsonVal::as_arr) {
        for item in arr {
            let Some(canon_ref) = resolve_export_verse_ref(item) else {
                skipped += 1;
                continue;
            };
            let body = item
                .get("note")
                .and_then(JsonVal::as_str)
                .map(str::trim)
                .unwrap_or("");
            let date = normalize_date(item.get("updated").and_then(JsonVal::as_str))
                .or_else(|| normalize_date(item.get("created").and_then(JsonVal::as_str)))
                .or_else(|| item.get("updated_ms").and_then(JsonVal::as_i64).and_then(iso_date_from_ms));

            let mut emitted_any = false;
            if !body.is_empty() {
                entries.push(RawEntry {
                    ref_str: canon_ref.clone(),
                    kind: "note",
                    text: Some(body.to_string()),
                    date: date.clone(),
                    tags: extract_inline_tags(body),
                    ..Default::default()
                });
                emitted_any = true;
            }

            if let Some(conflicts) = item.get("conflicts").and_then(JsonVal::as_arr) {
                let mut seen_conflicts: BTreeSet<String> = BTreeSet::new();
                for c in conflicts {
                    let cbody = c
                        .get("body")
                        .and_then(JsonVal::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if cbody.is_empty() || cbody == body || !seen_conflicts.insert(cbody.to_string()) {
                        continue;
                    }
                    let cdate = c
                        .get("updated_ms")
                        .and_then(JsonVal::as_i64)
                        .and_then(iso_date_from_ms)
                        .or_else(|| c.get("found").and_then(JsonVal::as_i64).and_then(iso_date_from_secs))
                        .or_else(|| date.clone());
                    let mut ctags = vec!["#conflict".to_string()];
                    for t in extract_inline_tags(cbody) {
                        if !ctags.contains(&t) {
                            ctags.push(t);
                        }
                    }
                    entries.push(RawEntry {
                        ref_str: canon_ref.clone(),
                        kind: "note",
                        text: Some(cbody.to_string()),
                        date: cdate,
                        tags: ctags,
                        ..Default::default()
                    });
                    conflict_copies += 1;
                    emitted_any = true;
                }
            }

            if !emitted_any {
                skipped += 1;
            }
        }
    }
    if conflict_copies > 0 {
        warnings.push(format!(
            "Imported {conflict_copies} sync conflict note copy(s) tagged #conflict."
        ));
    }

    // 3. Bookmarks (`mark underline #bookmark` + `#bookmark` note when `label` is non-empty)
    if let Some(arr) = root.get("bookmarks").and_then(JsonVal::as_arr) {
        for item in arr {
            let Some(canon_ref) = resolve_export_verse_ref(item) else {
                skipped += 1;
                continue;
            };
            let date = normalize_date(item.get("created").and_then(JsonVal::as_str))
                .or_else(|| item.get("updated_ms").and_then(JsonVal::as_i64).and_then(iso_date_from_ms));
            entries.push(RawEntry {
                ref_str: canon_ref.clone(),
                kind: "mark",
                style: Some("underline".into()),
                date: date.clone(),
                tags: vec!["#bookmark".into()],
                ..Default::default()
            });
            let label = item
                .get("label")
                .and_then(JsonVal::as_str)
                .map(str::trim)
                .unwrap_or("");
            if !label.is_empty() {
                let mut ntags = vec!["#bookmark".to_string()];
                for t in extract_inline_tags(label) {
                    if !ntags.contains(&t) {
                        ntags.push(t);
                    }
                }
                entries.push(RawEntry {
                    ref_str: canon_ref,
                    kind: "note",
                    text: Some(label.to_string()),
                    date,
                    tags: ntags,
                    ..Default::default()
                });
            }
        }
    }

    // 4. Reading history sessions -> `read` entries
    if let Some(arr) = root.get("history").and_then(JsonVal::as_arr) {
        for item in arr {
            let Some(book) = item.get("book").and_then(JsonVal::as_str) else {
                skipped += 1;
                continue;
            };
            let Some(chapter) = item.get("chapter").and_then(JsonVal::as_i64).filter(|&c| c > 0) else {
                skipped += 1;
                continue;
            };
            let Some(date) = normalize_date(item.get("started").and_then(JsonVal::as_str)) else {
                skipped += 1;
                continue;
            };
            let furthest = item.get("furthest").and_then(JsonVal::as_i64).unwrap_or(0);
            let verses = item.get("verses").and_then(JsonVal::as_i64).unwrap_or(0);
            let chapter_cand = format!("{book}.{chapter}");
            let partial_cand = if verses > 0 && furthest > 0 && furthest < verses {
                Some(if furthest == 1 {
                    format!("{book}.{chapter}.1")
                } else {
                    format!("{book}.{chapter}.1-{furthest}")
                })
            } else {
                None
            };
            let resolved = partial_cand
                .as_deref()
                .and_then(parse_ref)
                .or_else(|| parse_ref(&chapter_cand));
            let Some(parsed) = resolved else {
                skipped += 1;
                continue;
            };
            let tr = normalize_tr_code(item.get("translation").and_then(JsonVal::as_str))
                .or_else(|| doc_tr.clone())
                .or_else(|| default_tr.map(str::to_string));
            entries.push(RawEntry {
                ref_str: parsed.canonical,
                kind: "read",
                date: Some(date),
                tr,
                ..Default::default()
            });
        }
    }

    // 5. Custom plan definitions + ticked reading plan progress -> `read ... [plan "..."]`
    let mut custom_plans: BTreeMap<String, (String, Vec<Vec<String>>)> = BTreeMap::new();
    if let Some(arr) = root.get("custom_plans").and_then(JsonVal::as_arr) {
        for cp in arr {
            let Some(id) = cp.get("id").and_then(JsonVal::as_str) else {
                continue;
            };
            let title = cp
                .get("title")
                .and_then(JsonVal::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(id)
                .to_string();
            let days: Vec<Vec<String>> = cp
                .get("days")
                .and_then(JsonVal::as_arr)
                .map(|day_arr| {
                    day_arr
                        .iter()
                        .map(|d| {
                            d.as_arr()
                                .map(|passages| {
                                    passages.iter().filter_map(parse_passage_ref).collect()
                                })
                                .unwrap_or_default()
                        })
                        .collect()
                })
                .unwrap_or_default();
            custom_plans.insert(id.to_string(), (title, days));
        }
    }

    if let Some(arr) = root.get("plans").and_then(JsonVal::as_arr) {
        for plan in arr {
            let Some(id) = plan.get("id").and_then(JsonVal::as_str) else {
                skipped += 1;
                continue;
            };
            let started = normalize_date(plan.get("started").and_then(JsonVal::as_str));

            let mut ticked: Vec<(usize, usize, Option<String>)> = Vec::new();
            if let Some(reads) = plan.get("reads").and_then(JsonVal::as_arr).filter(|a| !a.is_empty()) {
                for r in reads {
                    let Some(day) = r.get("day").and_then(JsonVal::as_i64).filter(|&d| d > 0) else {
                        continue;
                    };
                    let Some(passage) = r.get("passage").and_then(JsonVal::as_i64).filter(|&p| p >= 0) else {
                        continue;
                    };
                    let dt = r
                        .get("at")
                        .and_then(JsonVal::as_i64)
                        .and_then(iso_date_from_secs)
                        .or_else(|| {
                            r.get("updated_ms")
                                .and_then(JsonVal::as_i64)
                                .and_then(iso_date_from_ms)
                        });
                    ticked.push((day as usize, passage as usize, dt));
                }
            } else if let Some(pairs) = plan.get("read").and_then(JsonVal::as_arr) {
                for pair in pairs {
                    if let Some(tuple) = pair.as_arr() {
                        if tuple.len() == 2 {
                            if let (Some(day), Some(passage)) = (
                                tuple[0].as_i64().filter(|&d| d > 0),
                                tuple[1].as_i64().filter(|&p| p >= 0),
                            ) {
                                ticked.push((day as usize, passage as usize, None));
                            }
                        }
                    }
                }
            }

            if ticked.is_empty() {
                continue;
            }

            let resolved_plan: Option<(String, Vec<Vec<String>>)> = custom_plans
                .get(id)
                .cloned()
                .or_else(|| builtin_plan(id).map(|(t, d)| (t.to_string(), d)));

            let Some((plan_title, days)) = resolved_plan else {
                warnings.push(format!(
                    "Skipped reading plan \"{id}\" ({} ticked passage(s)): schedule not embedded in export.",
                    ticked.len()
                ));
                skipped += ticked.len();
                continue;
            };

            for (day, passage, exact_date) in ticked {
                let Some(ref_str) = days.get(day - 1).and_then(|d| d.get(passage)) else {
                    skipped += 1;
                    continue;
                };
                let date = exact_date
                    .or_else(|| started.as_deref().and_then(|s| add_days_iso(s, (day as i64) - 1)))
                    .or_else(|| started.clone());
                let Some(date) = date else {
                    skipped += 1;
                    continue;
                };
                entries.push(RawEntry {
                    ref_str: ref_str.clone(),
                    kind: "read",
                    date: Some(date),
                    plan: Some(plan_title.clone()),
                    tr: default_tr.map(str::to_string),
                    ..Default::default()
                });
            }
        }
    }

    (entries, skipped)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MdSection {
    None,
    Bookmarks,
    ReadingPlans,
    Highlights,
    Notes,
    ReadingHistory,
}

fn strip_bold_prefix(line: &str) -> Option<(&str, &str)> {
    let rest = line.strip_prefix("- **")?.trim_start();
    let end = rest.find("**")?;
    Some((rest[..end].trim(), rest[end + 2..].trim()))
}

fn import_bible_rs_markdown(
    content: &str,
    default_style: &str,
    default_tr: Option<&str>,
    _warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize) {
    let mut entries = Vec::new();
    let mut whole_hls: Vec<WholeHl> = Vec::new();
    let mut skipped = 0usize;
    let mut doc_tr: Option<String> = None;
    let mut section = MdSection::None;

    let mut cur_note_ref: Option<String> = None;
    let mut cur_note_lines: Vec<String> = Vec::new();
    let mut note_started_body = false;
    let mut in_leading_verse_quote = false;

    let flush_note = |cur_ref: &mut Option<String>,
                      cur_lines: &mut Vec<String>,
                      started_body: &mut bool,
                      in_verse_quote: &mut bool,
                      entries: &mut Vec<RawEntry>,
                      skipped: &mut usize| {
        if let Some(r) = cur_ref.take() {
            while cur_lines.first().is_some_and(|l| l.trim().is_empty()) {
                cur_lines.remove(0);
            }
            while cur_lines.last().is_some_and(|l| l.trim().is_empty()) {
                cur_lines.pop();
            }
            let body = cur_lines.join("\n");
            let trimmed = body.trim();
            if trimmed.is_empty() {
                *skipped += 1;
            } else {
                entries.push(RawEntry {
                    ref_str: r,
                    kind: "note",
                    text: Some(trimmed.to_string()),
                    tags: extract_inline_tags(trimmed),
                    ..Default::default()
                });
            }
        }
        cur_lines.clear();
        *started_body = false;
        *in_verse_quote = false;
    };

    for raw_line in content.lines() {
        let line = raw_line.trim_end_matches('\r');
        let trimmed = line.trim();

        if doc_tr.is_none() && trimmed.starts_with("Exported from Bible on ") {
            if let Some((_, after)) = trimmed.split_once("verse text:") {
                doc_tr = normalize_tr_code(Some(after.trim()));
            }
            continue;
        }

        if let Some(h2) = trimmed.strip_prefix("## ") {
            flush_note(
                &mut cur_note_ref,
                &mut cur_note_lines,
                &mut note_started_body,
                &mut in_leading_verse_quote,
                &mut entries,
                &mut skipped,
            );
            section = match h2.trim().to_ascii_lowercase().as_str() {
                "bookmarks" => MdSection::Bookmarks,
                "reading plans" => MdSection::ReadingPlans,
                "highlights" => MdSection::Highlights,
                "notes" => MdSection::Notes,
                "reading history" => MdSection::ReadingHistory,
                _ => MdSection::None,
            };
            continue;
        }

        match section {
            MdSection::None | MdSection::ReadingPlans => {}
            MdSection::Bookmarks => {
                if let Some((ref_raw, after)) = strip_bold_prefix(trimmed) {
                    let Some((canon_ref, _)) = normalize_external_ref(ref_raw) else {
                        skipped += 1;
                        continue;
                    };
                    entries.push(RawEntry {
                        ref_str: canon_ref.clone(),
                        kind: "mark",
                        style: Some("underline".into()),
                        tags: vec!["#bookmark".into()],
                        ..Default::default()
                    });
                    let label = after
                        .strip_prefix('—')
                        .or_else(|| after.strip_prefix('–'))
                        .or_else(|| after.strip_prefix('-'))
                        .map(str::trim)
                        .unwrap_or("");
                    if !label.is_empty() {
                        let mut ntags = vec!["#bookmark".to_string()];
                        for t in extract_inline_tags(label) {
                            if !ntags.contains(&t) {
                                ntags.push(t);
                            }
                        }
                        entries.push(RawEntry {
                            ref_str: canon_ref,
                            kind: "note",
                            text: Some(label.to_string()),
                            tags: ntags,
                            ..Default::default()
                        });
                    }
                }
            }
            MdSection::Highlights => {
                if trimmed.starts_with("### ") || trimmed.is_empty() {
                    continue;
                }
                if let Some((ref_raw, after)) = strip_bold_prefix(trimmed) {
                    let Some((canon_ref, _)) = normalize_external_ref(ref_raw) else {
                        skipped += 1;
                        continue;
                    };
                    let (color_opt, body_rest) = if let Some(rest) = after.strip_prefix('(') {
                        if let Some(close) = rest.find(')') {
                            (Some(rest[..close].trim()), rest[close + 1..].trim())
                        } else {
                            (None, after)
                        }
                    } else {
                        (None, after)
                    };
                    let style = map_color_to_style(color_opt, default_style);
                    let is_excerpt = body_rest.starts_with('…')
                        || body_rest.ends_with('…')
                        || body_rest.starts_with("...")
                        || body_rest.ends_with("...");
                    if is_excerpt {
                        let clean_quote = body_rest
                            .trim_start_matches('…')
                            .trim_end_matches('…')
                            .trim_start_matches("...")
                            .trim_end_matches("...")
                            .trim();
                        if !clean_quote.is_empty() {
                            let tr = default_tr.map(str::to_string).or_else(|| doc_tr.clone());
                            entries.push(RawEntry {
                                ref_str: canon_ref,
                                kind: "mark",
                                style: Some(style),
                                quote: Some(clean_quote.to_string()),
                                tr,
                                ..Default::default()
                            });
                            continue;
                        }
                    }
                    if let Some(p) = parse_ref(&canon_ref) {
                        if let (Some(ch), Some(vs)) = (p.chapter, p.verse_start) {
                            if p.end_chapter.is_none_or(|ec| ec == ch) && p.verse_end.is_none_or(|ve| ve == vs) {
                                whole_hls.push(WholeHl {
                                    book: p.book,
                                    chapter: ch,
                                    verse: vs,
                                    style,
                                    date: None,
                                });
                                continue;
                            }
                        }
                    }
                    entries.push(RawEntry {
                        ref_str: canon_ref,
                        kind: "mark",
                        style: Some(style),
                        tr: default_tr.map(str::to_string),
                        ..Default::default()
                    });
                }
            }
            MdSection::Notes => {
                if let Some(h3) = trimmed.strip_prefix("### ") {
                    flush_note(
                        &mut cur_note_ref,
                        &mut cur_note_lines,
                        &mut note_started_body,
                        &mut in_leading_verse_quote,
                        &mut entries,
                        &mut skipped,
                    );
                    if let Some((canon_ref, _)) = normalize_external_ref(h3.trim()) {
                        cur_note_ref = Some(canon_ref);
                    } else {
                        skipped += 1;
                    }
                    continue;
                }
                if cur_note_ref.is_some() {
                    if !note_started_body {
                        if trimmed.is_empty() {
                            if in_leading_verse_quote {
                                in_leading_verse_quote = false;
                                note_started_body = true;
                            }
                            continue;
                        }
                        if trimmed.starts_with('>') {
                            in_leading_verse_quote = true;
                            continue;
                        }
                        in_leading_verse_quote = false;
                        note_started_body = true;
                    }
                    cur_note_lines.push(line.trim_end().to_string());
                }
            }
            MdSection::ReadingHistory => {
                if let Some(rest) = trimmed.strip_prefix("- ") {
                    let split = rest
                        .split_once(" — ")
                        .or_else(|| rest.split_once(" – "))
                        .or_else(|| rest.split_once(" - "));
                    let Some((date_raw, tail)) = split else {
                        continue;
                    };
                    let Some(date) = normalize_date(Some(date_raw.trim())) else {
                        skipped += 1;
                        continue;
                    };
                    let head_part = tail.split(',').next().unwrap_or(tail).trim();
                    let (ref_raw, line_tr) = if let Some(open) = head_part.rfind('(') {
                        if head_part.ends_with(')') && open > 0 {
                            let inside = head_part[open + 1..head_part.len() - 1].trim();
                            (head_part[..open].trim(), normalize_tr_code(Some(inside)))
                        } else {
                            (head_part, None)
                        }
                    } else {
                        (head_part, None)
                    };
                    let Some((canon_ref, ref_tr)) = normalize_external_ref(ref_raw) else {
                        skipped += 1;
                        continue;
                    };
                    let tr = line_tr
                        .or(ref_tr)
                        .or_else(|| doc_tr.clone())
                        .or_else(|| default_tr.map(str::to_string));
                    entries.push(RawEntry {
                        ref_str: canon_ref,
                        kind: "read",
                        date: Some(date),
                        tr,
                        ..Default::default()
                    });
                }
            }
        }
    }

    flush_note(
        &mut cur_note_ref,
        &mut cur_note_lines,
        &mut note_started_body,
        &mut in_leading_verse_quote,
        &mut entries,
        &mut skipped,
    );
    push_collapsed_whole_highlights(whole_hls, default_tr, &mut entries);

    (entries, skipped)
}
