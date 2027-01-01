//! Transport-agnostic JSON bridge helpers shared by `interleaf-wasm` and `interleaf-ffi`.
//!
//! Keeps request parsing, response serialization, and cached search-engine lifecycle in one
//! single-source module so WASM and C-FFI remain thin ABI shells with zero duplicated logic.

#[cfg(feature = "full")]
use crate::atlas::{build_leaf_atlas_json, DEFAULT_ATLAS_MAX_PASSAGES};
use crate::commit_diff::{
    describe_leaf_commit, describe_leaf_commit_to_json, resolve_commit_message,
};
#[cfg(feature = "full")]
use crate::convert::{
    convert_draft_blocks_with_request, plan_capture, CaptureBsbVerseInput, CapturePlanSpanInput,
    ConvertDraftOptions, ConvertEvidenceSelection,
};
#[cfg(feature = "full")]
use crate::extract::ExtractModel;
use crate::json::{
    parse_json, push_json_escaped, push_json_str_array, push_json_usize, JsonVal,
};
use crate::parser::{
    parse_document, parsed_document_from_json, validate_proposal_fragment, validate_where_expr,
    ParsedDocument,
};
use crate::phrase::{find_phrase_spans_utf16, find_phrase_spans_utf8};
use crate::query::{
    apply_tag_rules_with_corpus, computed_rule_marks_to_json, evaluate_query_with_index,
    evaluate_rules_with_corpus, CorpusIndex,
};
use crate::refs::{
    build_verse_range, compare_canonical_ref, expand_ref_to_verses, parse_ref,
    parsed_ref_to_json, ref_in_scope,
};
#[cfg(feature = "full")]
use crate::scripture_label::{
    engrave_scripture_label_facts_json, engrave_scripture_label_svg, ScriptureLabelTheme,
};
#[cfg(feature = "full")]
use crate::search::{
    parse_flat_search_pack_json, search_error_json, FlatSearchPack, ScriptureSearchEngine,
    ScriptureSearchResponse, SearchScratch,
};
use crate::workspace::{
    combine_documents_to_source, has_semantic_leaf_changes, merge_documents, merge_leaf_for_sync,
    normalize_tag, order_document, prepare_semantic_leaf_diff_pair, serialize_document,
    CombineOptions, LeafSourceFile, OrderMode,
};
use std::cmp::Ordering;

#[cfg(feature = "full")]
struct CachedSearchState {
    engine: ScriptureSearchEngine,
    scratch: SearchScratch,
}

/// Manages optional loaded `SearchPack` + lazily compiled `ScriptureSearchEngine` + reusable
/// scratch buffers. Wrapped in `RefCell` by WASM and `Mutex` by C-FFI.
#[cfg(feature = "full")]
#[derive(Default)]
pub struct SearchEngineCache {
    pack: Option<FlatSearchPack>,
    state: Option<CachedSearchState>,
    extract: Option<ExtractModel>,
}

/// Extracts top-level integer `"v"` and `"n"` header fields from a validated `SearchPackV3` JSON.
#[cfg(feature = "full")]
fn extract_pack_header_vn(raw: &str) -> (usize, usize) {
    let b = raw.as_bytes();
    let len = b.len();
    let mut i = 0usize;
    let mut depth = 0usize;
    let mut v_out: Option<usize> = None;
    let mut n_out: Option<usize> = None;
    while i < len && (v_out.is_none() || n_out.is_none()) {
        match b[i] {
            b'{' | b'[' => {
                depth += 1;
                i += 1;
            }
            b'}' | b']' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'"' => {
                let start = i + 1;
                i += 1;
                while i < len {
                    if b[i] == b'\\' {
                        i += 2;
                    } else if b[i] == b'"' {
                        break;
                    } else {
                        i += 1;
                    }
                }
                let key = &b[start..i.min(len)];
                if i < len {
                    i += 1;
                }
                if depth == 1 && (key == b"v" || key == b"n") {
                    while i < len && b[i].is_ascii_whitespace() {
                        i += 1;
                    }
                    if i < len && b[i] == b':' {
                        i += 1;
                        while i < len && b[i].is_ascii_whitespace() {
                            i += 1;
                        }
                        let num_start = i;
                        while i < len && b[i].is_ascii_digit() {
                            i += 1;
                        }
                        if let Ok(val) = raw[num_start..i].parse::<usize>() {
                            if key == b"v" {
                                v_out = Some(val);
                            } else {
                                n_out = Some(val);
                            }
                        }
                    }
                }
            }
            _ => i += 1,
        }
    }
    (v_out.unwrap_or(0), n_out.unwrap_or(0))
}

#[cfg(feature = "full")]
impl SearchEngineCache {
    pub const fn new() -> Self {
        Self {
            pack: None,
            state: None,
            extract: None,
        }
    }

    /// Invalidates the compiled search index (call whenever the loaded corpus changes).
    pub fn invalidate(&mut self) {
        self.state = None;
    }

    /// Returns `true` when a `SearchPackV3` payload is loaded in this cache.
    pub fn has_pack(&self) -> bool {
        self.pack.is_some()
    }

    /// Returns the loaded tiny extraction model (`il-bert-q8-v1`), if any.
    pub fn extract_model(&self) -> Option<&ExtractModel> {
        self.extract.as_ref()
    }

    /// Loads (or clears, when empty) a serialized `il-bert-q8-v1` JSON extract model pack.
    pub fn load_extract_pack_json(&mut self, raw: &str) -> String {
        if raw.trim().is_empty() {
            self.extract = None;
            return r#"{"ok":true,"v":0,"vocab":0}"#.to_string();
        }
        match ExtractModel::from_json_str(raw) {
            Ok(model) => {
                let v = model.version;
                let vocab = model.vocab_size;
                self.extract = Some(model);
                let mut out = String::with_capacity(64);
                out.push_str("{\"ok\":true,\"v\":");
                push_json_usize(&mut out, v);
                out.push_str(",\"vocab\":");
                push_json_usize(&mut out, vocab);
                out.push('}');
                out
            }
            Err(err) => {
                let mut out = String::with_capacity(err.len() + 32);
                out.push_str("{\"ok\":false,\"error\":");
                push_json_escaped(&mut out, &err);
                out.push('}');
                out
            }
        }
    }

    /// Runs the loaded `il-bert-q8-v1` span & virtual-border extractor on raw text.
    pub fn extract_spans_json(&self, text: &str) -> String {
        let Some(model) = self.extract.as_ref() else {
            return r#"{"ok":false,"error":"Extract model pack not loaded","wordCount":0,"spans":[]}"#
                .to_string();
        };
        model.extract(text).to_json(text)
    }

    /// Loads (or clears, when empty) a serialized `SearchPackV3` JSON payload into a compact
    /// flat-arena `FlatSearchPack` parsed once and borrowed across lazy index builds.
    pub fn load_pack_json(&mut self, raw: &str) -> String {
        if raw.trim().is_empty() {
            self.pack = None;
            self.state = None;
            return r#"{"ok":true,"v":0,"n":0}"#.to_string();
        }
        match parse_flat_search_pack_json(raw) {
            Ok(pack) => {
                let (v, n) = extract_pack_header_vn(raw);
                self.pack = Some(pack);
                self.state = None;
                let mut out = String::with_capacity(48);
                out.push_str("{\"ok\":true,\"v\":");
                push_json_usize(&mut out, v);
                out.push_str(",\"n\":");
                push_json_usize(&mut out, n);
                out.push('}');
                out
            }
            Err(err) => {
                let mut out = String::with_capacity(err.len() + 32);
                out.push_str("{\"ok\":false,\"error\":");
                push_json_escaped(&mut out, &err);
                out.push('}');
                out
            }
        }
    }

    /// Runs a deterministic Scripture search returning the typed response (reusing compiled index).
    pub fn search_response(
        &mut self,
        corpus: &CorpusIndex,
        query: &str,
        active_tr: &str,
        limit: usize,
        ignore_book_hint: bool,
    ) -> ScriptureSearchResponse {
        if self.state.is_none() {
            let engine = ScriptureSearchEngine::build_from_flat(&corpus.verses, self.pack.as_ref());
            let scratch = SearchScratch::new(engine.doc_count(), engine.label_count());
            self.state = Some(CachedSearchState { engine, scratch });
        }
        let st = self.state.as_mut().unwrap();
        st.engine.search(
            &corpus.verses,
            query,
            active_tr,
            limit,
            ignore_book_hint,
            &mut st.scratch,
        )
    }

    /// Executes a deterministic Scripture search JSON request against `corpus`.
    pub fn search_json(&mut self, corpus: Option<&CorpusIndex>, raw: &str) -> String {
        let Ok(val) = parse_json(raw) else {
            return search_error_json("Invalid search input JSON");
        };
        let query = val.get("query").and_then(JsonVal::as_str).unwrap_or("");
        let active_tr = val
            .get("activeTranslation")
            .and_then(JsonVal::as_str)
            .unwrap_or("BSB");
        let limit = val
            .get("limit")
            .and_then(JsonVal::as_i64)
            .unwrap_or(24)
            .clamp(1, 50) as usize;
        let ignore_book_hint = val
            .get("ignoreBookHint")
            .and_then(JsonVal::as_bool)
            .unwrap_or(false);

        let Some(corpus) = corpus else {
            return search_error_json("Corpus not loaded");
        };
        self.search_response(corpus, query, active_tr, limit, ignore_book_hint)
            .to_json()
    }

    /// Converts closed fenced draft blocks (`::: ... :::` standalone or indented `  :::` inside
    /// `@REF`) into proposed `.leaf` statements using explicit reference parsing, passage geometry,
    /// and offline `v6-Det` Scripture grounding.
    pub fn convert_draft_blocks_json(&mut self, corpus: Option<&CorpusIndex>, raw: &str) -> String {
        let Ok(val) = parse_json(raw) else {
            return r#"{"source":"","preview":"","convertedBlocks":0,"convertedArtifacts":0,"remainingBlocks":0,"changed":false,"hasElidedProse":false,"paraphraseLinks":[],"evidenceCandidates":[],"focusedDraft":null,"effectiveDate":null,"artifacts":[]}"#.to_string();
        };
        let source = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
        let active_tr = val
            .get("activeTranslation")
            .and_then(JsonVal::as_str)
            .unwrap_or("BSB");
        let today = val.get("today").and_then(JsonVal::as_str).unwrap_or("");
        let hint = val.get("hint").and_then(JsonVal::as_str).unwrap_or("");
        let keep_prose = val
            .get("keepProse")
            .and_then(JsonVal::as_bool)
            .unwrap_or(false);
        let target_line = val
            .get("targetLine")
            .and_then(JsonVal::as_i64)
            .filter(|&n| n > 0)
            .map(|n| n as usize);
        let draft_text = val
            .get("draftText")
            .and_then(JsonVal::as_str)
            .filter(|s| !s.trim().is_empty());
        let anchor_ref = val
            .get("anchorRef")
            .and_then(JsonVal::as_str)
            .filter(|s| !s.trim().is_empty());
        let human_anchored = val
            .get("humanAnchored")
            .and_then(JsonVal::as_bool)
            .unwrap_or(false);
        let evidence_refs: Vec<ConvertEvidenceSelection> = val
            .get("evidenceRefs")
            .and_then(JsonVal::as_arr)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let r = item.get("ref").and_then(JsonVal::as_str)?.trim();
                        if r.is_empty() {
                            return None;
                        }
                        let rel = item
                            .get("rel")
                            .and_then(JsonVal::as_str)
                            .unwrap_or("see")
                            .to_string();
                        Some(ConvertEvidenceSelection {
                            ref_str: r.to_string(),
                            rel,
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let selected_artifacts_owned: Option<Vec<usize>> = val
            .get("selectedArtifacts")
            .and_then(JsonVal::as_arr)
            .map(|arr| {
                arr.iter()
                    .filter_map(|v| v.as_i64().filter(|&n| n >= 0).map(|n| n as usize))
                    .collect()
            });
        let header_source = val
            .get("headerSource")
            .and_then(JsonVal::as_str)
            .filter(|s| !s.is_empty());
        let date_override = val
            .get("dateOverride")
            .and_then(JsonVal::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let mut opts = ConvertDraftOptions {
            default_hint: hint,
            keep_prose,
            target_line,
            draft_text,
            anchor_ref,
            evidence_refs: &evidence_refs,
            human_anchored,
            selected_artifacts: selected_artifacts_owned.as_deref(),
            date_override,
        };
        if let Some(full_source) = header_source {
            let wrapped = crate::mutations::wrap_slice_with_header(full_source, source);
            let header_line_offset = wrapped
                .strip_suffix('\n')
                .and_then(|s| s.strip_suffix(source))
                .map(|prefix| prefix.matches('\n').count())
                .unwrap_or(0);
            opts.target_line = opts.target_line.map(|line| line + header_line_offset);
            let mut res = convert_draft_blocks_with_request(
                &wrapped,
                corpus,
                Some(self),
                active_tr,
                today,
                &opts,
            );
            if let Some(fd) = res.focused_draft.as_mut() {
                fd.line = fd.line.saturating_sub(header_line_offset);
                fd.end_line = fd.end_line.saturating_sub(header_line_offset);
            }
            if res.changed {
                res.source = crate::mutations::strip_header_directives_only(&res.source);
            } else {
                res.source = source.to_string();
            }
            return res.to_json();
        }
        convert_draft_blocks_with_request(source, corpus, Some(self), active_tr, today, &opts)
            .to_json()
    }

    /// Unified single-source Capture / Email span router (`il-bert-q8-v1` + `v6-Det` + BSB grounding).
    /// Accepts `{ spans, chapterHint?, today?, activeTranslation?, bsbVerses? }` and returns a
    /// strictly zero-prose routing plan `{ ok, upgradedCount, xrefCount, plan }`.
    pub fn plan_capture_json(&mut self, corpus: Option<&CorpusIndex>, raw: &str) -> String {
        let Ok(val) = parse_json(raw) else {
            return r#"{"ok":false,"upgradedCount":0,"xrefCount":0,"plan":{}}"#.to_string();
        };
        let mut spans: Vec<CapturePlanSpanInput> = Vec::new();
        if let Some(arr) = val.get("spans").and_then(JsonVal::as_arr) {
            for (idx, item) in arr.iter().enumerate() {
                let id = item
                    .get("id")
                    .and_then(JsonVal::as_i64)
                    .map(|n| n.max(0) as usize)
                    .unwrap_or(idx);
                let text = item
                    .get("text")
                    .or_else(|| item.get("rawText"))
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .to_string();
                let detected_refs: Vec<String> = item
                    .get("detectedRefs")
                    .and_then(JsonVal::as_arr)
                    .map(|a| {
                        a.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                let paragraph = item
                    .get("paragraph")
                    .and_then(JsonVal::as_i64)
                    .map(|n| n.max(0) as usize);
                let is_date_meta = item
                    .get("isDateMeta")
                    .and_then(JsonVal::as_bool)
                    .unwrap_or(false);
                let stripped_heading = item
                    .get("strippedHeading")
                    .and_then(JsonVal::as_str)
                    .map(str::to_string);
                spans.push(CapturePlanSpanInput {
                    id,
                    text,
                    detected_refs,
                    paragraph,
                    is_date_meta,
                    stripped_heading,
                });
            }
        }
        let mut bsb_verses: Vec<CaptureBsbVerseInput> = Vec::new();
        if let Some(arr) = val.get("bsbVerses").and_then(JsonVal::as_arr) {
            for item in arr {
                let Some(ref_str) = item.get("ref").and_then(JsonVal::as_str) else {
                    continue;
                };
                let text = item
                    .get("text")
                    .and_then(JsonVal::as_str)
                    .unwrap_or("")
                    .to_string();
                let entities = item
                    .get("entities")
                    .and_then(JsonVal::as_arr)
                    .map(|a| {
                        a.iter()
                            .filter_map(|v| v.as_str().map(str::to_string))
                            .collect()
                    })
                    .unwrap_or_default();
                bsb_verses.push(CaptureBsbVerseInput {
                    ref_str: ref_str.to_string(),
                    text,
                    entities,
                });
            }
        }
        let chapter_hint = val.get("chapterHint").and_then(JsonVal::as_str);
        let today = val.get("today").and_then(JsonVal::as_str).unwrap_or("");
        let active_tr = val
            .get("activeTranslation")
            .and_then(JsonVal::as_str)
            .unwrap_or("BSB");
        plan_capture(
            &spans,
            chapter_hint,
            today,
            active_tr,
            &bsb_verses,
            corpus,
            Some(self),
        )
        .to_json()
    }
}

pub fn normalize_tag_str(raw: &str) -> String {
    normalize_tag(raw).unwrap_or_default()
}

pub fn format_usize_json(n: usize) -> String {
    let mut out = String::new();
    push_json_usize(&mut out, n);
    out
}

pub fn parse_source_files_from_array(arr: &[JsonVal]) -> Vec<LeafSourceFile> {
    arr.iter()
        .map(|f| LeafSourceFile {
            name: f
                .get("name")
                .and_then(JsonVal::as_str)
                .unwrap_or("study.leaf")
                .to_string(),
            source: f
                .get("source")
                .and_then(JsonVal::as_str)
                .unwrap_or("")
                .to_string(),
        })
        .collect()
}

pub fn parse_doc_from_request(val: &JsonVal) -> ParsedDocument {
    if let Some(doc_val) = val.get("doc") {
        parsed_document_from_json(doc_val)
    } else if let Some(arr) = val.get("files").and_then(JsonVal::as_arr) {
        let files = parse_source_files_from_array(arr);
        merge_documents(&files)
    } else {
        let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
        parse_document(src)
    }
}

pub fn merge_documents_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return parse_document("").to_json();
    };
    let files = val
        .as_arr()
        .or_else(|| val.get("files").and_then(JsonVal::as_arr))
        .map(|arr| parse_source_files_from_array(arr))
        .unwrap_or_default();
    merge_documents(&files).to_json()
}

pub fn validate_where_result(expr: &str) -> String {
    match validate_where_expr(expr) {
        Ok(()) => String::new(),
        Err(e) => e,
    }
}

pub fn evaluate_query_json(raw: &str, corpus: Option<&CorpusIndex>) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"ok":false,"error":"Invalid query input JSON","target":"artifacts","groupBy":null,"orderBy":null,"limit":null,"total":0,"totalBeforeLimit":0,"count":0,"items":[]}"#
            .to_string();
    };
    let query = val.get("query").and_then(JsonVal::as_str).unwrap_or("");
    let active_tr = val
        .get("activeTranslation")
        .and_then(JsonVal::as_str)
        .unwrap_or("BSB");
    let include_computed = val
        .get("includeComputedRules")
        .and_then(JsonVal::as_bool)
        .unwrap_or(false);
    let doc = parse_doc_from_request(&val);
    evaluate_query_with_index(query, &doc, active_tr, corpus, include_computed).to_json()
}

pub fn evaluate_rules_json(raw: &str, corpus: Option<&CorpusIndex>) -> String {
    let Ok(val) = parse_json(raw) else {
        return "[]".to_string();
    };
    let active_tr = val
        .get("activeTranslation")
        .and_then(JsonVal::as_str)
        .unwrap_or("BSB");
    let doc = parse_doc_from_request(&val);
    let marks = evaluate_rules_with_corpus(&doc, active_tr, corpus);
    computed_rule_marks_to_json(&marks)
}

pub fn apply_tag_rules_json(raw: &str, corpus: Option<&CorpusIndex>) -> String {
    let Ok(val) = parse_json(raw) else {
        return parse_document("").to_json();
    };
    let active_tr = val
        .get("activeTranslation")
        .and_then(JsonVal::as_str)
        .unwrap_or("BSB");
    let doc = parse_doc_from_request(&val);
    apply_tag_rules_with_corpus(&doc, active_tr, corpus).to_json()
}

pub fn parse_ref_json(raw: &str) -> String {
    match parse_ref(raw) {
        Some(p) => parsed_ref_to_json(&p),
        None => "null".to_string(),
    }
}

pub fn expand_ref_json(raw: &str) -> String {
    let verses = expand_ref_to_verses(raw);
    let mut out = String::with_capacity(verses.len() * 12 + 4);
    push_json_str_array(&mut out, &verses);
    out
}

pub fn ref_in_scope_json(raw: &str) -> &'static str {
    let Ok(val) = parse_json(raw) else {
        return "0";
    };
    let r = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
    let s = val.get("scope").and_then(JsonVal::as_str).unwrap_or("");
    if ref_in_scope(r, s) { "1" } else { "0" }
}

pub fn compare_canonical_ref_json(raw: &str) -> &'static str {
    let Ok(val) = parse_json(raw) else {
        return "0";
    };
    let a = val.get("a").and_then(JsonVal::as_str).unwrap_or("");
    let b = val.get("b").and_then(JsonVal::as_str).unwrap_or("");
    match compare_canonical_ref(a, b) {
        Ordering::Less => "-1",
        Ordering::Equal => "0",
        Ordering::Greater => "1",
    }
}

pub fn build_verse_range_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"canonical":"","verses":[]}"#.to_string();
    };
    let anchor = val.get("anchor").and_then(JsonVal::as_str).unwrap_or("");
    let focus = val.get("focus").and_then(JsonVal::as_str).unwrap_or("");
    let (canonical, verses) = build_verse_range(anchor, focus);
    let mut out = String::with_capacity(verses.len() * 12 + 48);
    out.push_str("{\"canonical\":");
    push_json_escaped(&mut out, &canonical);
    out.push_str(",\"verses\":");
    push_json_str_array(&mut out, &verses);
    out.push('}');
    out
}

pub fn has_semantic_leaf_changes_json(raw: &str) -> &'static str {
    let Ok(val) = parse_json(raw) else {
        return "1";
    };
    let before = val.get("before").and_then(JsonVal::as_str).unwrap_or("");
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    if has_semantic_leaf_changes(before, after) { "1" } else { "0" }
}

pub fn prepare_semantic_leaf_diff_pair_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"before":"","after":""}"#.to_string();
    };
    let before = val.get("before").and_then(JsonVal::as_str).unwrap_or("");
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    let (b, a) = prepare_semantic_leaf_diff_pair(before, after);
    let mut out = String::with_capacity(b.len() + a.len() + 32);
    out.push_str("{\"before\":");
    push_json_escaped(&mut out, &b);
    out.push_str(",\"after\":");
    push_json_escaped(&mut out, &a);
    out.push('}');
    out
}

pub fn describe_leaf_commit_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        let empty = describe_leaf_commit(Some(""), "", "study.leaf");
        return describe_leaf_commit_to_json(&empty);
    };
    let before = val.get("before").and_then(JsonVal::as_str);
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    let path = val
        .get("path")
        .and_then(JsonVal::as_str)
        .unwrap_or("study.leaf");
    let desc = describe_leaf_commit(before, after, path);
    describe_leaf_commit_to_json(&desc)
}

pub fn resolve_commit_message_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return "Update study.leaf".to_string();
    };
    let before = val.get("before").and_then(JsonVal::as_str);
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    let explicit = val.get("message").and_then(JsonVal::as_str);
    let path = val
        .get("path")
        .and_then(JsonVal::as_str)
        .unwrap_or("study.leaf");
    let include_body = val
        .get("includeBody")
        .and_then(JsonVal::as_bool)
        .unwrap_or(false);
    resolve_commit_message(before, after, explicit, path, include_body)
}

pub fn serialize_document_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return String::new();
    };
    serialize_document(&parsed_document_from_json(&val))
}

pub fn order_document_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return String::new();
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let mode_str = val.get("mode").and_then(JsonVal::as_str).unwrap_or("recent");
    let mode = OrderMode::parse(mode_str).unwrap_or(OrderMode::Recent);
    order_document(src, mode)
}

pub fn combine_documents_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"source":"","added":0,"skippedDuplicates":0,"filesMerged":0}"#.to_string();
    };
    let files = val
        .get("files")
        .and_then(JsonVal::as_arr)
        .map(|arr| parse_source_files_from_array(arr))
        .unwrap_or_default();
    let opts_val = val.get("options");
    let opts = CombineOptions {
        title: opts_val
            .and_then(|o| o.get("title"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        by: opts_val
            .and_then(|o| o.get("by"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        via: opts_val
            .and_then(|o| o.get("via"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        date: opts_val
            .and_then(|o| o.get("date"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        extra_tags: opts_val
            .and_then(|o| o.get("extraTags"))
            .and_then(JsonVal::as_arr)
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        tag_from_filename: opts_val
            .and_then(|o| o.get("tagFromFilename"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false),
        dedupe: opts_val
            .and_then(|o| o.get("dedupe"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(true),
        order: opts_val
            .and_then(|o| o.get("order"))
            .and_then(JsonVal::as_str)
            .and_then(OrderMode::parse)
            .unwrap_or(OrderMode::Canonical),
    };
    let res = combine_documents_to_source(&files, &opts);
    let mut json = String::with_capacity(res.source.len() + 128);
    json.push_str("{\"source\":");
    push_json_escaped(&mut json, &res.source);
    json.push_str(",\"added\":");
    push_json_usize(&mut json, res.added);
    json.push_str(",\"skippedDuplicates\":");
    push_json_usize(&mut json, res.skipped_duplicates);
    json.push_str(",\"filesMerged\":");
    push_json_usize(&mut json, res.files_merged);
    json.push('}');
    json
}

pub fn merge_leaf_for_sync_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"merged":"","changed":false,"strategy":"identical","stats":{"keptLocal":0,"keptRemote":0,"respectedDeletions":0}}"#
            .to_string();
    };
    let local = val
        .get("localSource")
        .and_then(JsonVal::as_str)
        .unwrap_or("");
    let remote = val
        .get("remoteSource")
        .and_then(JsonVal::as_str)
        .unwrap_or("");
    let base = val.get("baseSource").and_then(JsonVal::as_str);
    let res = merge_leaf_for_sync(local, remote, base);
    let mut json = String::with_capacity(res.merged.len() + 192);
    json.push_str("{\"merged\":");
    push_json_escaped(&mut json, &res.merged);
    json.push_str(",\"changed\":");
    json.push_str(if res.changed { "true" } else { "false" });
    json.push_str(",\"strategy\":");
    push_json_escaped(&mut json, res.strategy);
    json.push_str(",\"stats\":{\"keptLocal\":");
    push_json_usize(&mut json, res.stats.kept_local);
    json.push_str(",\"keptRemote\":");
    push_json_usize(&mut json, res.stats.kept_remote);
    json.push_str(",\"respectedDeletions\":");
    push_json_usize(&mut json, res.stats.respected_deletions);
    json.push_str("}}");
    json
}

#[cfg(feature = "full")]
pub fn build_leaf_atlas_request_json(raw: &str) -> String {
    if raw.trim_start().starts_with('{') {
        if let Ok(val) = parse_json(raw) {
            if let Some(src) = val.get("source").and_then(JsonVal::as_str) {
                let max_p = val
                    .get("maxPassages")
                    .and_then(JsonVal::as_i64)
                    .map(|n| n.max(0) as usize)
                    .unwrap_or(DEFAULT_ATLAS_MAX_PASSAGES);
                return build_leaf_atlas_json(src, max_p);
            }
        }
    }
    build_leaf_atlas_json(raw, DEFAULT_ATLAS_MAX_PASSAGES)
}

#[cfg(feature = "full")]
pub fn engrave_scripture_label_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"ok":false,"error":"Invalid JSON request"}"#.to_string();
    };
    let source = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let title_ov = val
        .get("titleOverride")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty());
    let scope_lbl = val
        .get("scopeLabel")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.is_empty());
    let fmt = val.get("format").and_then(JsonVal::as_str).unwrap_or("svg");
    if fmt == "json" {
        return engrave_scripture_label_facts_json(source, title_ov, scope_lbl);
    }
    let theme = if let Some(tid) = val.get("themeId").and_then(JsonVal::as_i64) {
        if tid < 0 {
            None
        } else {
            ScriptureLabelTheme::from_id(tid as u32)
        }
    } else if let Some(tname) = val.get("theme").and_then(JsonVal::as_str) {
        ScriptureLabelTheme::from_name(tname)
    } else {
        Some(ScriptureLabelTheme::Paper)
    };
    let Some(theme) = theme else {
        return r#"{"ok":false,"error":"Unknown Scripture Label theme"}"#.to_string();
    };
    let embed = val.get("embed").and_then(JsonVal::as_bool).unwrap_or(false);
    let (svg, width, height) =
        engrave_scripture_label_svg(source, title_ov, scope_lbl, theme, embed);
    let svg_bytes = svg.len();
    let mut out = String::with_capacity(svg_bytes + 96);
    out.push_str("{\"ok\":true,\"svg\":");
    push_json_escaped(&mut out, &svg);
    out.push_str(",\"width\":");
    push_json_usize(&mut out, width as usize);
    out.push_str(",\"height\":");
    push_json_usize(&mut out, height as usize);
    out.push_str(",\"svgBytes\":");
    push_json_usize(&mut out, svg_bytes);
    out.push('}');
    out
}

pub fn validate_proposal_json(source: &str) -> String {
    validate_proposal_fragment(source).to_json()
}

pub fn find_phrase_spans_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return "[]".to_string();
    };
    let text = val.get("text").and_then(JsonVal::as_str).unwrap_or("");
    let quote = val.get("quote").and_then(JsonVal::as_str).unwrap_or("");
    let find_all = val.get("all").and_then(JsonVal::as_bool).unwrap_or(false);
    let unit = val.get("unit").and_then(JsonVal::as_str).unwrap_or("utf16");

    let spans = if unit == "utf8" {
        find_phrase_spans_utf8(text, quote, find_all)
    } else {
        find_phrase_spans_utf16(text, quote, find_all)
    };
    if spans.is_empty() {
        return "[]".to_string();
    }
    let mut out = String::with_capacity(spans.len() * 26 + 2);
    out.push('[');
    for (i, sp) in spans.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"start\":");
        push_json_usize(&mut out, sp.start);
        out.push_str(",\"end\":");
        push_json_usize(&mut out, sp.end);
        out.push('}');
    }
    out.push(']');
    out
}

#[cfg(all(test, feature = "full"))]
mod tests {
    use super::*;

    #[test]
    fn bridge_json_roundtrips_and_fallbacks() {
        assert_eq!(ref_in_scope_json(r#"{"ref":"ROM.8.1","scope":"ROM.8"}"#), "1");
        assert_eq!(ref_in_scope_json("not json"), "0");
        assert_eq!(compare_canonical_ref_json(r#"{"a":"GEN.1.1","b":"REV.22.21"}"#), "-1");
        assert_eq!(compare_canonical_ref_json("bad"), "0");
        assert_eq!(expand_ref_json("ROM.8.1-2"), r#"["ROM.8.1","ROM.8.2"]"#);
        assert_eq!(parse_ref_json("bogus"), "null");
        assert!(parse_ref_json("Rom 8:1").contains("\"ROM.8.1\""));
        assert!(build_verse_range_json(r#"{"anchor":"ROM.8.3","focus":"ROM.8.1"}"#).contains("\"ROM.8.1-3\""));
        assert_eq!(has_semantic_leaf_changes_json("bad"), "1");
        assert_eq!(
            has_semantic_leaf_changes_json(r#"{"before":"by human:d\n@ROM.8.1\n  mark gold #b #a\n","after":"by human:d\n@ROM.8.1\n  mark gold #a #b\n"}"#),
            "0"
        );
        assert!(describe_leaf_commit_json("bad").contains("\"counts\":{"));
        assert_eq!(resolve_commit_message_json("bad"), "Update study.leaf");
        assert!(evaluate_query_json("bad", None).contains("\"ok\":false"));
        assert_eq!(evaluate_rules_json("bad", None), "[]");
        assert_eq!(find_phrase_spans_json("bad"), "[]");
        assert_eq!(
            find_phrase_spans_json(
                r#"{"text":"Therefore, there is now no condemnation.","quote":"no "}"#
            ),
            r#"[{"start":24,"end":26}]"#
        );
        assert_eq!(
            find_phrase_spans_json(r#"{"text":"Now no one says no.","quote":"no","all":true,"unit":"utf8"}"#),
            r#"[{"start":4,"end":6},{"start":16,"end":18}]"#
        );

        let mut cache = SearchEngineCache::new();
        assert_eq!(cache.load_pack_json(""), r#"{"ok":true,"v":0,"n":0}"#);
        assert!(cache.search_json(None, r#"{"query":"grace"}"#).contains("Corpus not loaded"));
    }

    #[test]
    fn scoped_format_and_convert_only_touch_active_view() {
        use crate::mutations::{
            extract_scoped_script, format_scoped_slice, splice_scoped_script,
        };

        let full = "\
title \"Study\"
v11n eng
by human:dylan
date 2026-12-18

@GEN.1.1
  mark   gold   #z #a
  :::
  Untouched draft in Genesis
  :::

@HAG.1.14
  mark gold [by human:dylan, date 2026-12-18]
@HAG.1.1
  mark   blue   #b #a

@ROM.8.1
  mark gold
";

        // 1. Clean chapter (ROM.8) reports neither dirty format nor convertible drafts
        let rom_slice = extract_scoped_script(full, "chapter", "ROM.8");
        let rom_fmt = format_scoped_slice(full, &rom_slice.text, OrderMode::Canonical);
        assert!(!rom_fmt.changed, "clean chapter should not report dirty: {:?}", rom_fmt);
        assert!(!rom_fmt.has_convert_drafts, "ROM.8 has no drafts");

        // 2. Messy chapter (HAG.1) formats & orders ONLY HAG.1 while eliding file-header by/date
        //    and leaving GEN.1.1's messy spacing + draft completely untouched byte-for-byte.
        let hag_slice = extract_scoped_script(full, "chapter", "HAG.1");
        let hag_fmt = format_scoped_slice(full, &hag_slice.text, OrderMode::Canonical);
        assert!(hag_fmt.changed);
        assert!(!hag_fmt.preserve_lines);
        assert!(!hag_fmt.has_convert_drafts);
        assert!(!hag_fmt.text.contains("by human:dylan"), "must not leak borrowed header:\n{}", hag_fmt.text);
        assert!(
            hag_fmt.text.starts_with("@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14\n  mark gold"),
            "unexpected formatted slice:\n{}",
            hag_fmt.text
        );
        // Idempotent on second run
        let hag_fmt2 = format_scoped_slice(full, &hag_fmt.text, OrderMode::Canonical);
        assert!(!hag_fmt2.changed);
        assert_eq!(hag_fmt2.text, hag_fmt.text);

        let after_hag_fmt = splice_scoped_script(full, "chapter", "HAG.1", &hag_fmt.text);
        assert!(
            after_hag_fmt.contains("@GEN.1.1\n  mark   gold   #z #a\n  :::\n  Untouched draft in Genesis\n  :::"),
            "GEN.1.1 must remain untouched byte-for-byte:\n{after_hag_fmt}"
        );
        assert!(after_hag_fmt.contains("@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14\n  mark gold"));

        // 3. Block comments at top of a scoped slice survive scoped format cleanly
        let with_comment = "by human:dylan\n\n@GEN.1.1\n  mark   gold\n\n# Haggai intro\n@HAG.1.1\n  mark   blue\n";
        let c_slice = extract_scoped_script(with_comment, "chapter", "HAG.1");
        let c_fmt = format_scoped_slice(with_comment, &c_slice.text, OrderMode::Canonical);
        assert_eq!(c_fmt.text, "# Haggai intro\n@HAG.1.1\n  mark blue");

        // 4. Scoped convert via headerSource + targetLine converts ONLY the active chapter's draft
        //    (offsetting targetLine across the borrowed header and returning focusedDraft lines in slice coords),
        //    leaving Genesis's draft untouched when spliced back into study.leaf.
        let both_drafts = "\
by human:dylan

@GEN.1.1
  :::
  Untouched draft in Genesis
  :::

@HAG.1.14
  mark gold
  :::
  Sermon takeaway on stirred spirits
  :::
";
        let hag_draft_slice = extract_scoped_script(both_drafts, "chapter", "HAG.1");
        assert!(format_scoped_slice(both_drafts, &hag_draft_slice.text, OrderMode::Recent).has_convert_drafts);
        let hag_parsed = crate::parser::parse_document(&hag_draft_slice.text);
        let hag_draft_line = hag_parsed.drafts.first().map(|d| d.line).expect("HAG draft line");
        let mut req = String::from("{\"source\":");
        push_json_escaped(&mut req, &hag_draft_slice.text);
        req.push_str(",\"headerSource\":");
        push_json_escaped(&mut req, both_drafts);
        req.push_str(&format!(
            ",\"targetLine\":{hag_draft_line},\"activeTranslation\":\"BSB\",\"today\":\"2026-12-21\",\"hint\":\"\",\"keepProse\":false}}"
        ));
        let mut cache = SearchEngineCache::new();
        let out_json = cache.convert_draft_blocks_json(None, &req);
        let val = parse_json(&out_json).expect("valid json");
        assert_eq!(val.get("changed").and_then(JsonVal::as_bool), Some(true));
        assert_eq!(
            val.get("focusedDraft")
                .and_then(|v| v.get("line"))
                .and_then(JsonVal::as_i64),
            Some(hag_draft_line as i64),
            "focusedDraft.line must remain in slice coordinates: {out_json}"
        );
        let converted_slice = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
        let preview = val.get("preview").and_then(JsonVal::as_str).unwrap_or("");
        assert!(!converted_slice.contains("by human:dylan"), "converted slice must not include header:\n{converted_slice}");
        assert!(preview.contains("Sermon takeaway on stirred spirits"));
        assert!(!preview.contains("Untouched draft in Genesis"), "preview must exclude out-of-scope drafts:\n{preview}");

        let after_hag_conv = splice_scoped_script(both_drafts, "chapter", "HAG.1", converted_slice);
        assert!(
            after_hag_conv.contains("@GEN.1.1\n  :::\n  Untouched draft in Genesis\n  :::"),
            "GEN.1.1 draft must remain untouched:\n{after_hag_conv}"
        );
        assert!(
            after_hag_conv.contains("@HAG.1.14\n  mark gold\n  note: [via tool:convert, date 2026-12-21]\n    Sermon takeaway on stirred spirits"),
            "HAG.1.14 draft should be converted in place:\n{after_hag_conv}"
        );
    }
}
