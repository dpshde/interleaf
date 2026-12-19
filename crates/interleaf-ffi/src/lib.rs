use interleaf_core::json::{
    parse_json, push_json_escaped, push_json_str_array, push_json_usize, JsonVal,
};
use interleaf_core::{
    apply_mutation_json_with_corpus, apply_tag_rules_with_corpus, books_catalog_json,
    build_leaf_atlas_json, build_verse_range,
    canonicalize_document, combine_documents_to_source, compare_canonical_ref, complete_leaf_json,
    computed_rule_marks_to_json, describe_leaf_commit, describe_leaf_commit_to_json,
    eng_book_verse_counts, evaluate_query_with_index, evaluate_rules_with_corpus,
    expand_ref_to_verses, format_document, has_semantic_leaf_changes, human_ref_label, lift_query,
    merge_documents, merge_leaf_for_sync, order_document, parse_document,
    parse_query_parts_json, parse_ref, parse_search_pack_json, parsed_document_from_json,
    parsed_ref_to_json, prepare_semantic_leaf_diff_pair, ref_in_scope, resolve_commit_message,
    safe_canonicalize_document, search_error_json, serialize_document,
    suggest_script_keywords_json, validate_where_expr, CombineOptions, CorpusIndex, LayerIndexStore,
    LeafSourceFile, OrderMode, ParsedDocument, ScriptureSearchEngine, SearchPack, SearchScratch,
    BOOKS, DEFAULT_ATLAS_MAX_PASSAGES,
};
use interleaf_import::{
    export_to_csv, export_to_html, export_to_json, export_to_markdown, import_to_leaf,
    parse_reference_verses_option, ExportMarkdownOptions, ImportOptions,
};
use std::cmp::Ordering;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::sync::{Mutex, OnceLock, RwLock};

struct CachedSearchState {
    engine: ScriptureSearchEngine,
    scratch: SearchScratch,
}

static CORPUS: OnceLock<RwLock<Option<CorpusIndex>>> = OnceLock::new();
static SEARCH_PACK: OnceLock<Mutex<Option<SearchPack>>> = OnceLock::new();
static SEARCH_STATE: OnceLock<Mutex<Option<CachedSearchState>>> = OnceLock::new();
static LAYERS: OnceLock<RwLock<LayerIndexStore>> = OnceLock::new();

fn layers_lock() -> &'static RwLock<LayerIndexStore> {
    LAYERS.get_or_init(|| RwLock::new(LayerIndexStore::default()))
}

fn corpus_lock() -> &'static RwLock<Option<CorpusIndex>> {
    CORPUS.get_or_init(|| RwLock::new(None))
}

fn search_pack_lock() -> &'static Mutex<Option<SearchPack>> {
    SEARCH_PACK.get_or_init(|| Mutex::new(None))
}

fn search_state_lock() -> &'static Mutex<Option<CachedSearchState>> {
    SEARCH_STATE.get_or_init(|| Mutex::new(None))
}

fn cstr_to_str<'a>(ptr: *const c_char) -> &'a str {
    if ptr.is_null() {
        return "";
    }
    unsafe { CStr::from_ptr(ptr) }.to_str().unwrap_or("")
}

fn string_to_cptr(s: String) -> *mut c_char {
    let sanitized = if s.as_bytes().contains(&0) {
        s.replace('\0', "")
    } else {
        s
    };
    CString::new(sanitized)
        .unwrap_or_else(|_| CString::new("").unwrap())
        .into_raw()
}

fn parse_doc_from_request(val: &JsonVal) -> ParsedDocument {
    if let Some(doc_val) = val.get("doc") {
        parsed_document_from_json(doc_val)
    } else if let Some(arr) = val.get("files").and_then(JsonVal::as_arr) {
        let files: Vec<LeafSourceFile> = arr
            .iter()
            .map(|f| LeafSourceFile {
                name: f.get("name").and_then(JsonVal::as_str).unwrap_or("study.leaf").to_string(),
                source: f.get("source").and_then(JsonVal::as_str).unwrap_or("").to_string(),
            })
            .collect();
        merge_documents(&files)
    } else {
        let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
        parse_document(src)
    }
}

fn parse_export_md_opts(val: Option<&JsonVal>, default_obsidian: bool) -> ExportMarkdownOptions {
    let base = if default_obsidian {
        ExportMarkdownOptions::obsidian_default()
    } else {
        ExportMarkdownOptions::markdown_default()
    };
    let Some(o) = val else { return base };
    ExportMarkdownOptions {
        wikilinks: o.get("wikilinks").and_then(JsonVal::as_bool).unwrap_or(base.wikilinks),
        include_rules: o.get("includeRules").and_then(JsonVal::as_bool).unwrap_or(base.include_rules),
        include_frontmatter: o
            .get("includeFrontmatter")
            .and_then(JsonVal::as_bool)
            .unwrap_or(base.include_frontmatter),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_free_string(ptr: *mut c_char) {
    if ptr.is_null() {
        return;
    }
    unsafe {
        let _ = CString::from_raw(ptr);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_parse_document(source: *const c_char) -> *mut c_char {
    string_to_cptr(parse_document(cstr_to_str(source)).to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_merge_documents(files_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(files_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(parse_document("").to_json());
    };
    let files: Vec<LeafSourceFile> = val
        .as_arr()
        .or_else(|| val.get("files").and_then(JsonVal::as_arr))
        .map(|arr| {
            arr.iter()
                .map(|f| LeafSourceFile {
                    name: f.get("name").and_then(JsonVal::as_str).unwrap_or("study.leaf").to_string(),
                    source: f.get("source").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    string_to_cptr(merge_documents(&files).to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_format_document(source: *const c_char) -> *mut c_char {
    string_to_cptr(format_document(cstr_to_str(source)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_canonicalize_document(source: *const c_char) -> *mut c_char {
    string_to_cptr(canonicalize_document(cstr_to_str(source)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_safe_canonicalize_document(source: *const c_char) -> *mut c_char {
    string_to_cptr(safe_canonicalize_document(cstr_to_str(source)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_has_semantic_leaf_changes(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr("1".to_string());
    };
    let before = val.get("before").and_then(JsonVal::as_str).unwrap_or("");
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    string_to_cptr(if has_semantic_leaf_changes(before, after) { "1" } else { "0" }.to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_prepare_semantic_leaf_diff_pair(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(r#"{"before":"","after":""}"#.to_string());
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
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_describe_leaf_commit(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(r#"{"subject":"Update study.leaf","body":[],"message":"Update study.leaf","hasChanges":false,"isInitial":false,"totalChanges":0,"headerChanges":[],"counts":{}}"#.to_string());
    };
    let before = val.get("before").and_then(JsonVal::as_str);
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    let path = val.get("path").and_then(JsonVal::as_str).unwrap_or("study.leaf");
    let desc = describe_leaf_commit(before, after, path);
    string_to_cptr(describe_leaf_commit_to_json(&desc))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_resolve_commit_message(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr("Update study.leaf".to_string());
    };
    let before = val.get("before").and_then(JsonVal::as_str);
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    let explicit = val.get("message").and_then(JsonVal::as_str);
    let path = val.get("path").and_then(JsonVal::as_str).unwrap_or("study.leaf");
    let include_body = val.get("includeBody").and_then(JsonVal::as_bool).unwrap_or(false);
    string_to_cptr(resolve_commit_message(before, after, explicit, path, include_body))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_serialize_document(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(String::new());
    };
    string_to_cptr(serialize_document(&parsed_document_from_json(&val)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_order_document(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(String::new());
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let mode_str = val.get("mode").and_then(JsonVal::as_str).unwrap_or("recent");
    let mode = OrderMode::parse(mode_str).unwrap_or(OrderMode::Recent);
    string_to_cptr(order_document(src, mode))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_load_corpus(tsv: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(tsv);
    let index = CorpusIndex::from_tsv(raw);
    let count = index.len();
    if let Ok(mut guard) = corpus_lock().write() {
        *guard = if count == 0 { None } else { Some(index) };
    }
    if let Ok(mut state) = search_state_lock().lock() {
        *state = None;
    }
    let mut out = String::new();
    push_json_usize(&mut out, count);
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_evaluate_query(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(
            r#"{"ok":false,"error":"Invalid query input JSON","target":"artifacts","groupBy":null,"orderBy":null,"limit":null,"total":0,"totalBeforeLimit":0,"count":0,"items":[]}"#
                .to_string(),
        );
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
    let res = match corpus_lock().read() {
        Ok(guard) => evaluate_query_with_index(query, &doc, active_tr, guard.as_ref(), include_computed),
        Err(_) => evaluate_query_with_index(query, &doc, active_tr, None, include_computed),
    };
    string_to_cptr(res.to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_evaluate_rules(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr("[]".to_string());
    };
    let active_tr = val
        .get("activeTranslation")
        .and_then(JsonVal::as_str)
        .unwrap_or("BSB");
    let doc = parse_doc_from_request(&val);
    let marks = match corpus_lock().read() {
        Ok(guard) => evaluate_rules_with_corpus(&doc, active_tr, guard.as_ref()),
        Err(_) => Vec::new(),
    };
    string_to_cptr(computed_rule_marks_to_json(&marks))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_apply_tag_rules(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(parse_document("").to_json());
    };
    let active_tr = val
        .get("activeTranslation")
        .and_then(JsonVal::as_str)
        .unwrap_or("BSB");
    let doc = parse_doc_from_request(&val);
    let tagged = match corpus_lock().read() {
        Ok(guard) => apply_tag_rules_with_corpus(&doc, active_tr, guard.as_ref()),
        Err(_) => apply_tag_rules_with_corpus(&doc, active_tr, None),
    };
    string_to_cptr(tagged.to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_validate_where(expr: *const c_char) -> *mut c_char {
    match validate_where_expr(cstr_to_str(expr)) {
        Ok(()) => string_to_cptr(String::new()),
        Err(e) => string_to_cptr(e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_lift_query(raw: *const c_char) -> *mut c_char {
    string_to_cptr(lift_query(cstr_to_str(raw)).unwrap_or_default())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_parse_query_parts(raw: *const c_char) -> *mut c_char {
    string_to_cptr(parse_query_parts_json(cstr_to_str(raw)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_apply_mutation(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let guard = corpus_lock().read().ok();
    let corpus = guard.as_ref().and_then(|g| g.as_ref());
    string_to_cptr(apply_mutation_json_with_corpus(raw, corpus))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_books_catalog() -> *mut c_char {
    string_to_cptr(books_catalog_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_parse_ref(raw: *const c_char) -> *mut c_char {
    match parse_ref(cstr_to_str(raw)) {
        Some(p) => string_to_cptr(parsed_ref_to_json(&p)),
        None => string_to_cptr("null".to_string()),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_expand_ref(raw: *const c_char) -> *mut c_char {
    let verses = expand_ref_to_verses(cstr_to_str(raw));
    let mut out = String::with_capacity(verses.len() * 12 + 4);
    push_json_str_array(&mut out, &verses);
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_ref_in_scope(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr("0".to_string());
    };
    let r = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
    let s = val.get("scope").and_then(JsonVal::as_str).unwrap_or("");
    string_to_cptr(if ref_in_scope(r, s) { "1" } else { "0" }.to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_human_ref_label(raw: *const c_char) -> *mut c_char {
    string_to_cptr(human_ref_label(cstr_to_str(raw)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_compare_canonical_ref(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr("0".to_string());
    };
    let a = val.get("a").and_then(JsonVal::as_str).unwrap_or("");
    let b = val.get("b").and_then(JsonVal::as_str).unwrap_or("");
    let out = match compare_canonical_ref(a, b) {
        Ordering::Less => "-1",
        Ordering::Equal => "0",
        Ordering::Greater => "1",
    };
    string_to_cptr(out.to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_build_verse_range(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(r#"{"canonical":"","verses":[]}"#.to_string());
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
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_combine_documents(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(
            r#"{"source":"","added":0,"skippedDuplicates":0,"filesMerged":0}"#.to_string(),
        );
    };
    let files: Vec<LeafSourceFile> = val
        .get("files")
        .and_then(JsonVal::as_arr)
        .map(|arr| {
            arr.iter()
                .map(|f| LeafSourceFile {
                    name: f.get("name").and_then(JsonVal::as_str).unwrap_or("study.leaf").to_string(),
                    source: f.get("source").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    let opts_val = val.get("options");
    let opts = CombineOptions {
        title: opts_val.and_then(|o| o.get("title")).and_then(JsonVal::as_str).map(str::to_string),
        by: opts_val.and_then(|o| o.get("by")).and_then(JsonVal::as_str).map(str::to_string),
        date: opts_val.and_then(|o| o.get("date")).and_then(JsonVal::as_str).map(str::to_string),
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
    string_to_cptr(json)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_merge_leaf_for_sync(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(
            r#"{"merged":"","changed":false,"strategy":"identical","stats":{"keptLocal":0,"keptRemote":0,"respectedDeletions":0}}"#
                .to_string(),
        );
    };
    let local = val.get("localSource").and_then(JsonVal::as_str).unwrap_or("");
    let remote = val.get("remoteSource").and_then(JsonVal::as_str).unwrap_or("");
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
    string_to_cptr(json)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_import_to_leaf(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(
            r#"{"format":"leaf","source":"","importedMarks":0,"importedNotes":0,"importedXrefs":0,"importedReads":0,"skipped":0,"warnings":["Invalid input JSON"]}"#
                .to_string(),
        );
    };
    let content = val.get("content").and_then(JsonVal::as_str).unwrap_or("");
    let opts_val = val.get("options");
    let opts = ImportOptions {
        format: opts_val.and_then(|o| o.get("format")).and_then(JsonVal::as_str).map(str::to_string),
        filename: opts_val.and_then(|o| o.get("filename")).and_then(JsonVal::as_str).map(str::to_string),
        by: opts_val.and_then(|o| o.get("by")).and_then(JsonVal::as_str).map(str::to_string),
        title: opts_val.and_then(|o| o.get("title")).and_then(JsonVal::as_str).map(str::to_string),
        default_style: opts_val.and_then(|o| o.get("defaultStyle")).and_then(JsonVal::as_str).map(str::to_string),
        default_tr: opts_val.and_then(|o| o.get("defaultTr")).and_then(JsonVal::as_str).map(str::to_string),
        extra_tags: opts_val
            .and_then(|o| o.get("extraTags"))
            .and_then(JsonVal::as_arr)
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default(),
        tag_from_filename: opts_val
            .and_then(|o| o.get("tagFromFilename"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false),
        min_votes: opts_val
            .and_then(|o| o.get("minVotes"))
            .and_then(JsonVal::as_i64)
            .unwrap_or(0),
        reference_verses: parse_reference_verses_option(opts_val),
    };
    let res = import_to_leaf(content, &opts);
    let mut json = String::with_capacity(res.source.len() + 192);
    json.push_str("{\"format\":");
    push_json_escaped(&mut json, &res.format);
    json.push_str(",\"source\":");
    push_json_escaped(&mut json, &res.source);
    json.push_str(",\"importedMarks\":");
    push_json_usize(&mut json, res.imported_marks);
    json.push_str(",\"importedNotes\":");
    push_json_usize(&mut json, res.imported_notes);
    json.push_str(",\"importedXrefs\":");
    push_json_usize(&mut json, res.imported_xrefs);
    json.push_str(",\"importedReads\":");
    push_json_usize(&mut json, res.imported_reads);
    json.push_str(",\"skipped\":");
    push_json_usize(&mut json, res.skipped);
    json.push_str(",\"warnings\":");
    push_json_str_array(&mut json, &res.warnings);
    json.push('}');
    string_to_cptr(json)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_export_markdown(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(String::new());
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let opts = parse_export_md_opts(val.get("options"), false);
    string_to_cptr(export_to_markdown(src, &opts))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_export_html(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(String::new());
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let include_rules = val
        .get("options")
        .and_then(|o| o.get("includeRules"))
        .and_then(JsonVal::as_bool)
        .unwrap_or(true);
    string_to_cptr(export_to_html(src, include_rules))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_export_csv(source: *const c_char) -> *mut c_char {
    string_to_cptr(export_to_csv(cstr_to_str(source)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_export_json(source: *const c_char) -> *mut c_char {
    string_to_cptr(export_to_json(cstr_to_str(source)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_eng_verse_counts() -> *mut c_char {
    let mut json = String::with_capacity(6144);
    json.push('{');
    let mut first_book = true;
    for book in BOOKS {
        if let Some(counts) = eng_book_verse_counts(book.code) {
            if !first_book {
                json.push(',');
            }
            first_book = false;
            push_json_escaped(&mut json, book.code);
            json.push_str(":[");
            for (i, &v) in counts.iter().enumerate() {
                if i > 0 {
                    json.push(',');
                }
                push_json_usize(&mut json, v as usize);
            }
            json.push(']');
        }
    }
    json.push('}');
    string_to_cptr(json)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_suggest_script_keywords(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(suggest_script_keywords_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_complete_leaf(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(complete_leaf_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_load_search_pack(pack_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(pack_json);
    if raw.trim().is_empty() {
        if let Ok(mut p) = search_pack_lock().lock() {
            *p = None;
        }
        if let Ok(mut s) = search_state_lock().lock() {
            *s = None;
        }
        return string_to_cptr(r#"{"ok":true,"v":0,"n":0}"#.to_string());
    }
    match parse_search_pack_json(raw) {
        Ok(pack) => {
            let v = pack.v as usize;
            let n = pack.n;
            if let Ok(mut p) = search_pack_lock().lock() {
                *p = Some(pack);
            }
            if let Ok(mut s) = search_state_lock().lock() {
                *s = None;
            }
            let mut out = String::with_capacity(48);
            out.push_str("{\"ok\":true,\"v\":");
            push_json_usize(&mut out, v);
            out.push_str(",\"n\":");
            push_json_usize(&mut out, n);
            out.push('}');
            string_to_cptr(out)
        }
        Err(err) => {
            let mut out = String::with_capacity(err.len() + 32);
            out.push_str("{\"ok\":false,\"error\":");
            push_json_escaped(&mut out, &err);
            out.push('}');
            string_to_cptr(out)
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_search_scripture(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(search_error_json("Invalid search input JSON"));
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

    let corpus_guard = match corpus_lock().read() {
        Ok(g) => g,
        Err(_) => return string_to_cptr(search_error_json("Corpus lock poisoned")),
    };
    let Some(corpus) = corpus_guard.as_ref() else {
        return string_to_cptr(search_error_json("Corpus not loaded"));
    };
    let Ok(mut state_guard) = search_state_lock().lock() else {
        return string_to_cptr(search_error_json("Search state lock poisoned"));
    };
    if state_guard.is_none() {
        let engine = match search_pack_lock().lock() {
            Ok(mut p) => {
                let eng = ScriptureSearchEngine::build(&corpus.verses, p.as_ref());
                if eng.is_pack_aligned() && eng.doc_count() >= 30_000 {
                    *p = None;
                }
                eng
            }
            Err(_) => ScriptureSearchEngine::build(&corpus.verses, None),
        };
        let scratch = SearchScratch::new(engine.doc_count(), engine.label_count());
        *state_guard = Some(CachedSearchState { engine, scratch });
    }
    let st = state_guard.as_mut().unwrap();
    let res = st.engine.search(
        &corpus.verses,
        query,
        active_tr,
        limit,
        ignore_book_hint,
        &mut st.scratch,
    );
    string_to_cptr(res.to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_register_layer(raw_layer: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(raw_layer);
    let ok = layers_lock()
        .write()
        .map(|mut store| store.register_raw(raw))
        .unwrap_or(false);
    string_to_cptr(if ok { "1".to_string() } else { String::new() })
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_query_layer(input_json: *const c_char) -> *mut c_char {
    let req = cstr_to_str(input_json);
    let corpus_guard = corpus_lock().read().ok();
    let corpus_ref = corpus_guard.as_ref().and_then(|g| g.as_ref());
    let out = layers_lock()
        .read()
        .map(|store| store.query_json(req, corpus_ref))
        .unwrap_or_default();
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_build_leaf_atlas(input: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input);
    if raw.trim_start().starts_with('{') {
        if let Ok(val) = parse_json(raw) {
            if let Some(src) = val.get("source").and_then(JsonVal::as_str) {
                let max_p = val
                    .get("maxPassages")
                    .and_then(JsonVal::as_i64)
                    .map(|n| n.max(0) as usize)
                    .unwrap_or(DEFAULT_ATLAS_MAX_PASSAGES);
                return string_to_cptr(build_leaf_atlas_json(src, max_p));
            }
        }
    }
    string_to_cptr(build_leaf_atlas_json(raw, DEFAULT_ATLAS_MAX_PASSAGES))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_parse_format_and_mutations() {
        let src = CString::new("by human:dylan\n@ROM.8.1\n  mark gold \"no condemnation\"\n").unwrap();
        let parsed_ptr = interleaf_parse_document(src.as_ptr());
        assert!(!parsed_ptr.is_null());
        let parsed = unsafe { CStr::from_ptr(parsed_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(parsed_ptr);
        assert!(parsed.contains("\"ROM.8.1\""));
        assert!(parsed.contains("\"gold\""));

        let fmt_ptr = interleaf_format_document(src.as_ptr());
        let formatted = unsafe { CStr::from_ptr(fmt_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(fmt_ptr);
        assert!(formatted.contains("by human:dylan"));
        assert!(formatted.contains("@ROM.8.1"));

        let cat_ptr = interleaf_books_catalog();
        let cat = unsafe { CStr::from_ptr(cat_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(cat_ptr);
        assert!(cat.contains("\"GEN\"") && cat.contains("\"DAG\""));

        let mut_req = CString::new(r#"{"op":"applyGuiMark","source":"by human:dylan\n","ref":"ROM.8.1","style":"blue","actor":"human:dylan"}"#).unwrap();
        let mut_ptr = interleaf_apply_mutation(mut_req.as_ptr());
        let mutated = unsafe { CStr::from_ptr(mut_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(mut_ptr);
        assert!(mutated.contains("@ROM.8.1\n  mark blue"));
    }
}
