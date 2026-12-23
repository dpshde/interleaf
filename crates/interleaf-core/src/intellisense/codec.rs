use super::*;
use crate::bridge::SearchEngineCache;
use crate::json::{parse_json, JsonVal};
use crate::query::CorpusIndex;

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
    if let Some(arr) = v.get("searchHits").and_then(JsonVal::as_arr) {
        p.search_hits = arr
            .iter()
            .filter_map(|x| {
                let r = x.get("ref").and_then(JsonVal::as_str)?;
                let text = x
                    .get("text")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .to_string();
                Some(ProviderSearchHit {
                    ref_str: r.to_string(),
                    text,
                })
            })
            .collect();
    }
    p
}

fn parse_request_json(val: &JsonVal) -> IntelliSenseRequest {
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

    IntelliSenseRequest {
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
    }
}

pub fn complete_leaf_json(input_json: &str) -> String {
    let Ok(val) = parse_json(input_json) else {
        return IntelliSenseResult::empty().to_json();
    };
    let req = parse_request_json(&val);
    complete_leaf(&req).to_json()
}

/// Runs `.leaf` IntelliSense and, when the cursor sits in a searchable passage-ref slot
/// (`[[...`, `xref -> ...`, `chain`, `@...`) with no pre-supplied `provider.searchHits`,
/// automatically resolves top `v6-Det` Scripture matches directly from the loaded
/// `CorpusIndex` + `SearchEngineCache` (when `SearchPackV3` is loaded).
pub fn complete_leaf_with_search_json(
    input_json: &str,
    corpus: Option<&CorpusIndex>,
    search: Option<&mut SearchEngineCache>,
) -> String {
    let Ok(val) = parse_json(input_json) else {
        return IntelliSenseResult::empty().to_json();
    };
    let mut req = parse_request_json(&val);
    let res = complete_leaf(&req);
    if res.items.is_empty() && req.provider.search_hits.is_empty() {
        if let (Some(sq), Some(corpus), Some(search)) =
            (res.search_query.as_deref(), corpus, search)
        {
            if search.has_pack() {
                let active_tr = if req.provider.active_translation.is_empty() {
                    "BSB"
                } else {
                    req.provider.active_translation.as_str()
                };
                let sr = search.search_response(corpus, sq, active_tr, 6, false);
                if !sr.results.is_empty() {
                    req.provider.search_hits = sr
                        .results
                        .into_iter()
                        .map(|h| ProviderSearchHit {
                            ref_str: h.canonical_ref,
                            text: h.text,
                        })
                        .collect();
                    return complete_leaf(&req).to_json();
                }
            }
        }
    }
    res.to_json()
}
