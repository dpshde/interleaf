//! Zero-dependency importer for `andcross-studio/open-library` (`andcross-points-tsv/1`)
//! public-domain & CC0 verse-anchored datasets.
//!
//! Format: one tab-separated line per point (`id \t h \t hv \t payload_json \t vectors_json`).
//! Supported payload shapes (all emit canonical Part I `.leaf` validated against `interleaf-core`):
//! - Scripture commentary passages (`kind == "passage"` with `commentary_ref` / `anchor` + `text`,
//!   e.g. Spurgeon *Treasury of David*, Haydock 77-book Catholic Commentary, Barnes NT Notes)
//! - Early Church Fathers citations by verse (`passages` array with `ref`, `author`, `work`, `snippet`)
//! - Classic Christian hymns by verse (`record == "hymn_ref"` with `osis`, `title`, `first_line`, `tier`)
//! - Catechism & CCC verse index (`record == "ccc_rows"` with `ref`, `ccc` paragraph numbers, `catechisms`)

use crate::commentary::{clean_prose, link_inline_refs, parse_flexible_ref, slugify_source_actor};
use crate::{MarkdownDocMeta, RawEntry};
use interleaf_core::json::{parse_json, JsonVal};
use interleaf_core::refs::parse_ref;
use std::collections::{BTreeSet, HashSet};

/// Detects whether a text buffer looks like `andcross-points-tsv/1` tabular JSON payloads.
pub(crate) fn looks_like_andcross_points_tsv(content: &str) -> bool {
    for raw_line in content.lines().take(8) {
        let line = raw_line.trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() >= 4 {
            let payload = cols[3].trim_start();
            if payload.starts_with('{')
                && (payload.contains("\"edition_id\"")
                    || payload.contains("\"commentary_ref\"")
                    || payload.contains("\"andcross-hymns/1\"")
                    || payload.contains("\"record\":\"hymn_ref\"")
                    || payload.contains("\"record\":\"ccc_rows\"")
                    || payload.contains("\"source\":\"andcross_book\"")
                    || (payload.contains("\"passages\"") && payload.contains("\"vk\"")))
            {
                return true;
            }
        }
    }
    false
}

/// Strips redundant leading verse/chapter markers from commentary prose when already anchored
/// directly to that verse (e.g. `"Verse 1. ..."`, `"Ver. 10. ..."`, `"1:1 ..."`).
fn strip_leading_commentary_verse_prefix(text: &str, anchor: &str) -> String {
    let Some(parsed) = parse_ref(anchor) else {
        return text.to_string();
    };
    let Some(vs) = parsed.verse_start else {
        return text.to_string();
    };
    let trimmed = text.trim_start();

    // 1. `"Verse N."` / `"Ver. N."` / `"V. N."` / `"Verses N-M."`
    for prefix in ["verses ", "verse ", "ver. ", "ver ", "v. "] {
        if trimmed.len() > prefix.len()
            && trimmed.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
        {
            let rest = trimmed[prefix.len()..].trim_start();
            let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            if digits.parse::<u16>().ok() == Some(vs) {
                let mut after = &rest[digits.len()..];
                // Optional range tail (`1-3`, `1–3`, `1, 2`)
                if let Some(r) = after
                    .strip_prefix('-')
                    .or_else(|| after.strip_prefix('\u{2013}'))
                    .or_else(|| after.strip_prefix(", "))
                {
                    let d2_len = r.bytes().take_while(|b| b.is_ascii_digit()).count();
                    if d2_len > 0 {
                        after = &r[d2_len..];
                    }
                }
                if let Some(body) = after
                    .strip_prefix(". ")
                    .or_else(|| after.strip_prefix(": "))
                    .or_else(|| after.strip_prefix(" — "))
                    .or_else(|| after.strip_prefix(" - "))
                {
                    let clean = body.trim_start();
                    if clean.len() >= 4 {
                        return clean.to_string();
                    }
                }
            }
        }
    }

    // 2. Leading `"CH:V "` or `"CH:V-V2 "` matching the anchor chapter and start verse
    if let Some(ch) = parsed.chapter {
        let ch_prefix = format!("{ch}:{vs}");
        if let Some(mut after) = trimmed.strip_prefix(&ch_prefix) {
            if let Some(r) = after.strip_prefix('-').or_else(|| after.strip_prefix('\u{2013}')) {
                let d2_len = r.bytes().take_while(|b| b.is_ascii_digit()).count();
                if d2_len > 0 {
                    after = &r[d2_len..];
                }
            }
            if let Some(body) = after
                .strip_prefix(' ')
                .or_else(|| after.strip_prefix(". "))
                .or_else(|| after.strip_prefix(": "))
            {
                let clean = body.trim_start();
                if clean.len() >= 4 {
                    return clean.to_string();
                }
            }
        }
    }

    text.to_string()
}

fn edition_default_actor(edition_id: &str) -> Option<String> {
    let low = edition_id.to_ascii_lowercase();
    if low.contains("spurgeon") || low.contains("treasury-of-david") {
        return Some("source:charles-spurgeon".into());
    }
    if low.contains("haydock") {
        return Some("source:george-leo-haydock".into());
    }
    if low.contains("barnes") {
        return Some("source:albert-barnes".into());
    }
    if low.contains("robertson") {
        return Some("source:at-robertson".into());
    }
    if low.contains("darby") {
        return Some("source:john-nelson-darby".into());
    }
    if low.contains("clarke") {
        return Some("source:adam-clarke".into());
    }
    if low.contains("gill") {
        return Some("source:john-gill".into());
    }
    if low.contains("hodge") {
        return Some("source:charles-hodge".into());
    }
    if low.contains("scofield") {
        return Some("source:ci-scofield".into());
    }
    slugify_source_actor(edition_id)
}

fn section_title_tag(section_title: &str) -> Option<&'static str> {
    let low = section_title.trim().to_ascii_lowercase();
    if low == "exposition" {
        Some("#exposition")
    } else if low.contains("quaint sayings") || low.contains("explanatory notes") {
        Some("#quaint-sayings")
    } else if low.contains("village preacher") || low.contains("hints to preachers") {
        Some("#hints-for-preachers")
    } else if low == "argument" || low == "overview" || low == "division" || low == "title" {
        Some("#chapter-intro")
    } else {
        None
    }
}

fn catechism_work_meta(work_id: &str) -> (&'static str, &'static str, &'static str) {
    match work_id {
        "westminster-larger-catechism-1896" => {
            ("Westminster Larger Catechism", "source:westminster-larger-catechism", "#reformed")
        }
        "westminster-shorter-catechism-1896" => {
            ("Westminster Shorter Catechism", "source:westminster-shorter-catechism", "#reformed")
        }
        "heidelberg-catechism-rpdc-1860" => {
            ("Heidelberg Catechism", "source:heidelberg-catechism", "#reformed")
        }
        "roman-catechism-donovan-1829" => {
            ("Roman Catechism (Trent)", "source:roman-catechism", "#catholic")
        }
        "luther-small-catechism-1882" => {
            ("Luther's Small Catechism", "source:luther-small-catechism", "#lutheran")
        }
        "philaret-longer-catechism-blackmore" => {
            ("Longer Catechism of the Orthodox Church (Philaret)", "source:philaret-catechism", "#orthodox")
        }
        "baltimore-catechism-1" | "baltimore-catechism-2" | "baltimore-catechism-3" => {
            ("Baltimore Catechism", "source:baltimore-catechism", "#catholic")
        }
        _ => ("Historic Catechism", "source:catechism", "#catechism"),
    }
}

fn clean_hymn_text(raw: &str) -> String {
    let cleaned = clean_prose(raw)
        .replace('\u{25aa}', "")
        .replace('\u{25ab}', "")
        .replace('\u{2022}', "");
    cleaned.trim().trim_end_matches('.').trim().to_string()
}

fn format_hymnal_label(hymnal: &str) -> String {
    let bare = hymnal.strip_prefix("hymnal:").unwrap_or(hymnal);
    let words: Vec<String> = bare
        .split('-')
        .filter(|s| !s.is_empty() && !s.chars().all(|c| c.is_ascii_digit()))
        .map(|w| {
            let mut cs = w.chars();
            match cs.next() {
                Some(first) => format!("{}{}", first.to_ascii_uppercase(), cs.as_str()),
                None => String::new(),
            }
        })
        .collect();
    words.join(" ")
}

/// Imports an `andcross-points-tsv/1` file (commentary passages, patristic citations by verse,
/// classic hymns by verse, or catechism/CCC verse references) into canonical Part I `.leaf`.
pub(crate) fn import_andcross(
    content: &str,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let mut entries: Vec<RawEntry> = Vec::new();
    let mut skipped = 0usize;
    let mut meta = MarkdownDocMeta::default();
    let mut seen_dedup: HashSet<(String, String, String)> = HashSet::new();

    for raw_line in content.lines() {
        let line = raw_line.trim_start_matches('\u{feff}').trim();
        if line.is_empty() {
            continue;
        }
        let payload_str = if line.starts_with('{') {
            line
        } else {
            let mut cols = line.split('\t');
            let _id = cols.next();
            let _h = cols.next();
            let _hv = cols.next();
            match cols.next() {
                Some(p) if p.trim_start().starts_with('{') => p,
                _ => continue,
            }
        };

        let Ok(obj) = parse_json(payload_str) else {
            skipped += 1;
            continue;
        };

        let record = obj.get("record").and_then(JsonVal::as_str).unwrap_or("");
        let kind = obj.get("kind").and_then(JsonVal::as_str).unwrap_or("");

        // Volume header metadata record
        if record == "volume" {
            if meta.title.is_none() {
                if let Some(t) = obj.get("title").and_then(JsonVal::as_str) {
                    let clean = clean_prose(t);
                    if !clean.is_empty() {
                        meta.title = Some(clean);
                    }
                }
            }
            if meta.by.is_none() {
                if let Some(ed) = obj.get("edition_id").and_then(JsonVal::as_str) {
                    meta.by = edition_default_actor(ed);
                } else if let Some(auth) = obj.get("author").and_then(JsonVal::as_str) {
                    meta.by = slugify_source_actor(auth);
                }
            }
            continue;
        }

        // Case 1: Early Church Fathers citations by verse (`fathers:citations-by-verse`)
        if let Some(passages) = obj.get("passages").and_then(JsonVal::as_arr) {
            if meta.by.is_none() {
                meta.by = Some("source:early-church-fathers".into());
            }
            if meta.title.is_none() {
                meta.title = Some("Early Church Fathers Scripture Citations".into());
            }
            let Some(raw_ref) = obj.get("ref").and_then(JsonVal::as_str) else {
                skipped += passages.len();
                continue;
            };
            let Some(anchor) = parse_flexible_ref(raw_ref, None, None) else {
                skipped += passages.len();
                continue;
            };

            for p in passages {
                let author = p.get("author").and_then(JsonVal::as_str).unwrap_or("").trim();
                let work = p.get("work").and_then(JsonVal::as_str).unwrap_or("").trim();
                let place = p.get("place").and_then(JsonVal::as_str).unwrap_or("").trim();
                let snippet_raw = p.get("snippet").and_then(JsonVal::as_str).unwrap_or("");
                let snippet = clean_prose(snippet_raw);
                if snippet.is_empty() {
                    continue;
                }

                let actor = slugify_source_actor(author)
                    .unwrap_or_else(|| "source:early-church-fathers".into());

                let mut citation_kind: Option<&'static str> = None;
                if let Some(cits) = p.get("citations").and_then(JsonVal::as_arr) {
                    for c in cits {
                        if let Some(arr) = c.as_arr() {
                            if let Some(k) = arr.get(6).and_then(JsonVal::as_str) {
                                if k.eq_ignore_ascii_case("quote") {
                                    citation_kind = Some("#quote");
                                    break;
                                } else if k.eq_ignore_ascii_case("allusion") {
                                    citation_kind = Some("#allusion");
                                }
                            }
                        }
                    }
                }

                let header = match (work.is_empty(), place.is_empty()) {
                    (false, false) => format!("{work} ({place}) — "),
                    (false, true) => format!("{work} — "),
                    (true, false) => format!("({place}) — "),
                    (true, true) => String::new(),
                };
                let body = link_inline_refs(&format!("{header}{snippet}"));
                let dedup_key = (anchor.clone(), actor.clone(), body.clone());
                if !seen_dedup.insert(dedup_key) {
                    continue;
                }

                let mut tags = vec!["#patristic".to_string()];
                if let Some(ck) = citation_kind {
                    tags.push(ck.to_string());
                }
                entries.push(RawEntry {
                    ref_str: anchor.clone(),
                    kind: "note",
                    text: Some(body),
                    tags,
                    by: Some(actor),
                    ..Default::default()
                });
            }
            continue;
        }

        // Case 2: Classic Christian Hymns by verse (`crossrefs:hymns`)
        if record == "hymn_ref" {
            if meta.by.is_none() {
                meta.by = Some("source:hymns".into());
            }
            if meta.title.is_none() {
                meta.title = Some("Classic Christian Hymns by Verse".into());
            }
            let raw_ref = obj
                .get("osis")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    obj.get("range")
                        .and_then(JsonVal::as_arr)
                        .and_then(|a| a.first())
                        .and_then(JsonVal::as_str)
                });
            let Some(raw_ref) = raw_ref else {
                skipped += 1;
                continue;
            };
            let Some(anchor) = parse_flexible_ref(raw_ref, None, None) else {
                skipped += 1;
                continue;
            };

            let title = obj
                .get("title")
                .and_then(JsonVal::as_str)
                .map(clean_hymn_text)
                .unwrap_or_default();
            let first_line = obj
                .get("first_line")
                .and_then(JsonVal::as_str)
                .map(clean_hymn_text)
                .unwrap_or_default();
            if title.is_empty() && first_line.is_empty() {
                continue;
            }
            let year = obj.get("year").and_then(JsonVal::as_i64);
            let hymnal = obj
                .get("hymnal")
                .and_then(JsonVal::as_str)
                .map(format_hymnal_label)
                .unwrap_or_default();

            let mut parts = Vec::new();
            if !title.is_empty() && !title.eq_ignore_ascii_case(&first_line) {
                parts.push(title);
            }
            if !first_line.is_empty() {
                parts.push(format!("\"{first_line}\""));
            }
            let mut line_txt = parts.join(" — ");
            match (hymnal.is_empty(), year) {
                (false, Some(y)) => line_txt.push_str(&format!(" ({hymnal}, {y})")),
                (false, None) => line_txt.push_str(&format!(" ({hymnal})")),
                (true, Some(y)) => line_txt.push_str(&format!(" ({y})")),
                (true, None) => {}
            }

            let dedup_key = (anchor.clone(), "source:hymns".into(), line_txt.clone());
            if !seen_dedup.insert(dedup_key) {
                continue;
            }

            let mut tags = vec!["#hymn".to_string()];
            if let Some(tier) = obj.get("tier").and_then(JsonVal::as_str) {
                match tier.to_ascii_lowercase().as_str() {
                    "paraphrase" => tags.push("#paraphrase".into()),
                    "quote" => tags.push("#quote".into()),
                    "allusion" => tags.push("#allusion".into()),
                    "theme" => tags.push("#theme".into()),
                    _ => {}
                }
            }
            entries.push(RawEntry {
                ref_str: anchor,
                kind: "note",
                text: Some(line_txt),
                tags,
                ..Default::default()
            });
            continue;
        }

        // Case 3: Catechism & CCC verse index (`crossrefs:ccc`)
        if record == "ccc_rows" {
            if meta.by.is_none() {
                meta.by = Some("source:catechisms".into());
            }
            if meta.title.is_none() {
                meta.title = Some("Catechism & CCC Scripture References".into());
            }
            let Some(raw_ref) = obj.get("ref").and_then(JsonVal::as_str) else {
                skipped += 1;
                continue;
            };
            let Some(anchor) = parse_flexible_ref(raw_ref, None, None) else {
                skipped += 1;
                continue;
            };

            if let Some(ccc_arr) = obj.get("ccc").and_then(JsonVal::as_arr) {
                let mut para_nums: BTreeSet<i64> = BTreeSet::new();
                for item in ccc_arr {
                    if let Some(n) = item.get("n").and_then(JsonVal::as_i64) {
                        para_nums.insert(n);
                    }
                }
                if !para_nums.is_empty() {
                    let list: Vec<String> = para_nums.iter().map(|n| format!("§{n}")).collect();
                    let body = format!(
                        "Catechism of the Catholic Church (1992): {}",
                        list.join(", ")
                    );
                    let dedup_key = (anchor.clone(), "source:ccc".into(), body.clone());
                    if seen_dedup.insert(dedup_key) {
                        entries.push(RawEntry {
                            ref_str: anchor.clone(),
                            kind: "note",
                            text: Some(body),
                            tags: vec!["#catechism".into(), "#ccc".into(), "#catholic".into()],
                            by: Some("source:ccc".into()),
                            ..Default::default()
                        });
                    }
                }
            }

            if let Some(cats) = obj.get("catechisms").and_then(JsonVal::as_arr) {
                for cat in cats {
                    let snippet = clean_prose(cat.get("s").and_then(JsonVal::as_str).unwrap_or(""));
                    if snippet.is_empty() {
                        continue;
                    }
                    let work_id = cat
                        .get("w")
                        .and_then(JsonVal::as_str)
                        .or_else(|| {
                            cat.get("p")
                                .and_then(JsonVal::as_str)
                                .and_then(|p| p.split(':').next())
                        })
                        .unwrap_or("");
                    let (work_title, actor, trad_tag) = catechism_work_meta(work_id);
                    let place = cat
                        .get("pl")
                        .and_then(JsonVal::as_str)
                        .map(clean_prose)
                        .unwrap_or_default();
                    let body = if place.is_empty() {
                        link_inline_refs(&format!("{work_title} — {snippet}"))
                    } else {
                        link_inline_refs(&format!("{work_title} ({place}) — {snippet}"))
                    };
                    let dedup_key = (anchor.clone(), actor.to_string(), body.clone());
                    if !seen_dedup.insert(dedup_key) {
                        continue;
                    }
                    let mut tags = vec!["#catechism".to_string()];
                    if trad_tag != "#catechism" {
                        tags.push(trad_tag.to_string());
                    }
                    entries.push(RawEntry {
                        ref_str: anchor.clone(),
                        kind: "note",
                        text: Some(body),
                        tags,
                        by: Some(actor.to_string()),
                        ..Default::default()
                    });
                }
            }
            continue;
        }

        // Case 4: Verse/pericope commentary passages (`kind == "passage"` with `commentary_ref`/`anchor`)
        if kind == "passage" {
            let raw_ref = obj
                .get("commentary_ref")
                .and_then(JsonVal::as_str)
                .filter(|s| !s.trim().is_empty())
                .or_else(|| obj.get("anchor").and_then(JsonVal::as_str));
            let Some(raw_ref) = raw_ref else {
                continue;
            };
            let Some(anchor) = parse_flexible_ref(raw_ref, None, None) else {
                skipped += 1;
                continue;
            };

            if meta.by.is_none() {
                if let Some(ed) = obj.get("edition_id").and_then(JsonVal::as_str) {
                    meta.by = edition_default_actor(ed);
                }
            }

            let raw_text = obj.get("text").and_then(JsonVal::as_str).unwrap_or("");
            let cleaned = clean_prose(raw_text);
            if cleaned.is_empty() {
                continue;
            }
            let without_prefix = strip_leading_commentary_verse_prefix(&cleaned, &anchor);
            let linked = link_inline_refs(&without_prefix);
            if linked.trim().is_empty() {
                continue;
            }

            let mut tags: Vec<String> = Vec::new();
            let scope = obj.get("scope").and_then(JsonVal::as_str).unwrap_or("");
            if scope == "book" {
                tags.push("#introduction".into());
            } else if scope == "chapter" {
                tags.push("#chapter-intro".into());
            }
            if let Some(st) = obj.get("section_title").and_then(JsonVal::as_str) {
                if let Some(t) = section_title_tag(st) {
                    let ts = t.to_string();
                    if !tags.contains(&ts) {
                        tags.push(ts);
                    }
                }
            }

            let dedup_key = (anchor.clone(), String::new(), linked.clone());
            if !seen_dedup.insert(dedup_key) {
                continue;
            }

            entries.push(RawEntry {
                ref_str: anchor,
                kind: "note",
                text: Some(linked),
                tags,
                ..Default::default()
            });
        }
    }

    if entries.is_empty() {
        warnings.push("andcross points TSV produced no anchored Scripture entries.".into());
    }
    (entries, skipped, meta)
}
