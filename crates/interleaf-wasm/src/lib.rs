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
    detect_import_format, export_to_csv, export_to_html, export_to_json, export_to_markdown,
    export_to_obsidian_vault, import_to_leaf, map_color_to_style, normalize_date,
    normalize_external_ref, parse_reference_verses_option, ExportMarkdownOptions, ImportOptions,
};
use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::cell::{Cell, RefCell};
use std::cmp::Ordering;

struct CachedSearchState {
    engine: ScriptureSearchEngine,
    scratch: SearchScratch,
}

thread_local! {
    static LAST_LEN: Cell<usize> = const { Cell::new(0) };
    static CORPUS: RefCell<Option<CorpusIndex>> = const { RefCell::new(None) };
    static SEARCH_PACK: RefCell<Option<SearchPack>> = const { RefCell::new(None) };
    static SEARCH_STATE: RefCell<Option<CachedSearchState>> = const { RefCell::new(None) };
    static LAYERS: RefCell<LayerIndexStore> = RefCell::new(LayerIndexStore::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = Layout::from_size_align(len, 1).unwrap();
    unsafe { std_alloc(layout) }
}

#[unsafe(no_mangle)]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let layout = Layout::from_size_align(len, 1).unwrap();
    unsafe { std_dealloc(ptr, layout) }
}

#[unsafe(no_mangle)]
pub extern "C" fn last_result_len() -> usize {
    LAST_LEN.with(|c| c.get())
}

fn read_input(ptr: *const u8, len: usize) -> &'static str {
    if ptr.is_null() || len == 0 {
        return "";
    }
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(slice).unwrap_or("")
}

fn write_output(s: &str) -> *mut u8 {
    let bytes = s.as_bytes();
    let len = bytes.len();
    LAST_LEN.with(|c| c.set(len));
    if len == 0 {
        return std::ptr::null_mut();
    }
    let out = alloc(len);
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out, len);
    }
    out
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

#[unsafe(no_mangle)]
pub extern "C" fn wasm_parse_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    write_output(&parse_document(src).to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_merge_documents(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(&parse_document("").to_json());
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
    write_output(&merge_documents(&files).to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_validate_where(ptr: *const u8, len: usize) -> *mut u8 {
    let expr = read_input(ptr, len);
    match validate_where_expr(expr) {
        Ok(()) => write_output(""),
        Err(e) => write_output(&e),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_lift_query(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    match lift_query(raw) {
        Some(q) => write_output(&q),
        None => write_output(""),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_parse_query_parts(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    write_output(&parse_query_parts_json(raw))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_load_corpus(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let index = CorpusIndex::from_tsv(raw);
    let count = index.len();
    CORPUS.with(|c| {
        *c.borrow_mut() = if count == 0 { None } else { Some(index) };
    });
    SEARCH_STATE.with(|s| {
        *s.borrow_mut() = None;
    });
    let mut out = String::new();
    push_json_usize(&mut out, count);
    write_output(&out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_evaluate_query(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(r#"{"ok":false,"error":"Invalid WASM query input JSON","target":"artifacts","groupBy":null,"orderBy":null,"limit":null,"total":0,"totalBeforeLimit":0,"count":0,"items":[]}"#);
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
    let res = CORPUS.with(|c| {
        let borrowed = c.borrow();
        evaluate_query_with_index(query, &doc, active_tr, borrowed.as_ref(), include_computed)
    });
    write_output(&res.to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_evaluate_rules(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("[]");
    };
    let active_tr = val
        .get("activeTranslation")
        .and_then(JsonVal::as_str)
        .unwrap_or("BSB");
    let doc = parse_doc_from_request(&val);
    let marks = CORPUS.with(|c| {
        let borrowed = c.borrow();
        evaluate_rules_with_corpus(&doc, active_tr, borrowed.as_ref())
    });
    write_output(&computed_rule_marks_to_json(&marks))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_apply_tag_rules(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(&parse_document("").to_json());
    };
    let active_tr = val
        .get("activeTranslation")
        .and_then(JsonVal::as_str)
        .unwrap_or("BSB");
    let doc = parse_doc_from_request(&val);
    let tagged = CORPUS.with(|c| {
        let borrowed = c.borrow();
        apply_tag_rules_with_corpus(&doc, active_tr, borrowed.as_ref())
    });
    write_output(&tagged.to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_apply_mutation(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| {
        let borrowed = c.borrow();
        apply_mutation_json_with_corpus(raw, borrowed.as_ref())
    });
    write_output(&out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_books_catalog(_ptr: *const u8, _len: usize) -> *mut u8 {
    write_output(&books_catalog_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_parse_ref(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    match parse_ref(raw) {
        Some(p) => write_output(&parsed_ref_to_json(&p)),
        None => write_output("null"),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_expand_ref(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let verses = expand_ref_to_verses(raw);
    let mut out = String::with_capacity(verses.len() * 12 + 4);
    push_json_str_array(&mut out, &verses);
    write_output(&out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_ref_in_scope(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("0");
    };
    let r = val.get("ref").and_then(JsonVal::as_str).unwrap_or("");
    let s = val.get("scope").and_then(JsonVal::as_str).unwrap_or("");
    write_output(if ref_in_scope(r, s) { "1" } else { "0" })
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_human_ref_label(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    write_output(&human_ref_label(raw))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_compare_canonical_ref(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("0");
    };
    let a = val.get("a").and_then(JsonVal::as_str).unwrap_or("");
    let b = val.get("b").and_then(JsonVal::as_str).unwrap_or("");
    let out = match compare_canonical_ref(a, b) {
        Ordering::Less => "-1",
        Ordering::Equal => "0",
        Ordering::Greater => "1",
    };
    write_output(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_build_verse_range(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(r#"{"canonical":"","verses":[]}"#);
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
    write_output(&out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_merge_leaf_for_sync(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(
            r#"{"merged":"","changed":false,"strategy":"identical","stats":{"keptLocal":0,"keptRemote":0,"respectedDeletions":0}}"#,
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
    write_output(&json)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_format_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    write_output(&format_document(src))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_canonicalize_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    write_output(&canonicalize_document(src))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_safe_canonicalize_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    write_output(&safe_canonicalize_document(src))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_has_semantic_leaf_changes(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("1");
    };
    let before = val.get("before").and_then(JsonVal::as_str).unwrap_or("");
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    write_output(if has_semantic_leaf_changes(before, after) { "1" } else { "0" })
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_prepare_semantic_leaf_diff_pair(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(r#"{"before":"","after":""}"#);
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
    write_output(&out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_describe_leaf_commit(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(r#"{"subject":"Update study.leaf","body":[],"message":"Update study.leaf","hasChanges":false,"isInitial":false,"totalChanges":0,"headerChanges":[],"counts":{}}"#);
    };
    let before = val.get("before").and_then(JsonVal::as_str);
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    let path = val.get("path").and_then(JsonVal::as_str).unwrap_or("study.leaf");
    let desc = describe_leaf_commit(before, after, path);
    write_output(&describe_leaf_commit_to_json(&desc))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_resolve_commit_message(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("Update study.leaf");
    };
    let before = val.get("before").and_then(JsonVal::as_str);
    let after = val.get("after").and_then(JsonVal::as_str).unwrap_or("");
    let explicit = val.get("message").and_then(JsonVal::as_str);
    let path = val.get("path").and_then(JsonVal::as_str).unwrap_or("study.leaf");
    let include_body = val.get("includeBody").and_then(JsonVal::as_bool).unwrap_or(false);
    write_output(&resolve_commit_message(before, after, explicit, path, include_body))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_serialize_document(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("");
    };
    let doc = parsed_document_from_json(&val);
    write_output(&serialize_document(&doc))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_order_document(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("");
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let mode_str = val.get("mode").and_then(JsonVal::as_str).unwrap_or("recent");
    let mode = OrderMode::parse(mode_str).unwrap_or(OrderMode::Recent);
    write_output(&order_document(src, mode))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_combine_documents(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(r#"{"source":"","added":0,"skippedDuplicates":0,"filesMerged":0}"#);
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
    write_output(&json)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_detect_import_format(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("markdown");
    };
    let content = val.get("content").and_then(JsonVal::as_str).unwrap_or("");
    let filename = val.get("filename").and_then(JsonVal::as_str);
    write_output(&detect_import_format(content, filename))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_map_color_to_style(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("gold");
    };
    let color = val.get("raw").and_then(JsonVal::as_str);
    let fallback = val.get("fallback").and_then(JsonVal::as_str).unwrap_or("gold");
    write_output(&map_color_to_style(color, fallback))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_normalize_date(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    match normalize_date(if raw.is_empty() { None } else { Some(raw) }) {
        Some(d) => write_output(&d),
        None => write_output(""),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_normalize_external_ref(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    match normalize_external_ref(raw) {
        Some((r, tr)) => {
            let mut out = String::with_capacity(r.len() + 32);
            out.push_str("{\"ref\":");
            push_json_escaped(&mut out, &r);
            out.push_str(",\"tr\":");
            match tr {
                Some(t) => push_json_escaped(&mut out, &t),
                None => out.push_str("null"),
            }
            out.push('}');
            write_output(&out)
        }
        None => write_output("null"),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_import_to_leaf(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(
            r#"{"format":"leaf","source":"","importedMarks":0,"importedNotes":0,"importedXrefs":0,"importedReads":0,"skipped":0,"warnings":["Invalid WASM input JSON"]}"#,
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
    write_output(&json)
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
pub extern "C" fn wasm_export_markdown(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("");
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let opts = parse_export_md_opts(val.get("options"), false);
    write_output(&export_to_markdown(src, &opts))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_obsidian(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(r#"{"files":[],"bookCount":0,"chainCount":0,"artifactCount":0}"#);
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let opts = parse_export_md_opts(val.get("options"), true);
    let res = export_to_obsidian_vault(src, &opts);
    let mut json = String::with_capacity(res.files.len() * 512 + 128);
    json.push_str("{\"files\":[");
    for (i, f) in res.files.iter().enumerate() {
        if i > 0 {
            json.push(',');
        }
        json.push_str("{\"path\":");
        push_json_escaped(&mut json, &f.path);
        json.push_str(",\"content\":");
        push_json_escaped(&mut json, &f.content);
        json.push('}');
    }
    json.push_str("],\"bookCount\":");
    push_json_usize(&mut json, res.book_count);
    json.push_str(",\"chainCount\":");
    push_json_usize(&mut json, res.chain_count);
    json.push_str(",\"artifactCount\":");
    push_json_usize(&mut json, res.artifact_count);
    json.push('}');
    write_output(&json)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_html(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("");
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let include_rules = val
        .get("options")
        .and_then(|o| o.get("includeRules"))
        .and_then(JsonVal::as_bool)
        .unwrap_or(true);
    write_output(&export_to_html(src, include_rules))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_csv(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    write_output(&export_to_csv(src))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_json(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    write_output(&export_to_json(src))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_eng_verse_counts(_ptr: *const u8, _len: usize) -> *mut u8 {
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
    write_output(&json)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_suggest_script_keywords(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    write_output(&suggest_script_keywords_json(raw))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_complete_leaf(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    write_output(&complete_leaf_json(raw))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_load_search_pack(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    if raw.trim().is_empty() {
        SEARCH_PACK.with(|p| *p.borrow_mut() = None);
        SEARCH_STATE.with(|s| *s.borrow_mut() = None);
        return write_output(r#"{"ok":true,"v":0,"n":0}"#);
    }
    match parse_search_pack_json(raw) {
        Ok(pack) => {
            let v = pack.v as usize;
            let n = pack.n;
            SEARCH_PACK.with(|p| *p.borrow_mut() = Some(pack));
            SEARCH_STATE.with(|s| *s.borrow_mut() = None);
            let mut out = String::with_capacity(48);
            out.push_str("{\"ok\":true,\"v\":");
            push_json_usize(&mut out, v);
            out.push_str(",\"n\":");
            push_json_usize(&mut out, n);
            out.push('}');
            write_output(&out)
        }
        Err(err) => {
            let mut out = String::with_capacity(err.len() + 32);
            out.push_str("{\"ok\":false,\"error\":");
            push_json_escaped(&mut out, &err);
            out.push('}');
            write_output(&out)
        }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_search_scripture(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(&search_error_json("Invalid search input JSON"));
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

    let json = CORPUS.with(|c| {
        let corpus_ref = c.borrow();
        let Some(corpus) = corpus_ref.as_ref() else {
            return search_error_json("Corpus not loaded");
        };
        SEARCH_STATE.with(|s| {
            let mut state_ref = s.borrow_mut();
            if state_ref.is_none() {
                let engine = SEARCH_PACK.with(|p| {
                    let pack_ref = p.borrow();
                    ScriptureSearchEngine::build(&corpus.verses, pack_ref.as_ref())
                });
                // Once built against the full aligned 31,086-verse pack, free raw JSON pack RAM
                if engine.is_pack_aligned() && engine.doc_count() >= 30_000 {
                    SEARCH_PACK.with(|p| *p.borrow_mut() = None);
                }
                let scratch = SearchScratch::new(engine.doc_count(), engine.label_count());
                *state_ref = Some(CachedSearchState { engine, scratch });
            }
            let st = state_ref.as_mut().unwrap();
            st.engine
                .search(
                    &corpus.verses,
                    query,
                    active_tr,
                    limit,
                    ignore_book_hint,
                    &mut st.scratch,
                )
                .to_json()
        })
    });
    write_output(&json)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_register_layer(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let ok = LAYERS.with(|l| l.borrow_mut().register_raw(raw));
    write_output(if ok { "1" } else { "" })
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_query_layer(ptr: *const u8, len: usize) -> *mut u8 {
    let req = read_input(ptr, len);
    let out = CORPUS.with(|c| {
        let corpus_ref = c.borrow();
        LAYERS.with(|l| l.borrow().query_json(req, corpus_ref.as_ref()))
    });
    write_output(&out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_build_leaf_atlas(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    if raw.trim_start().starts_with('{') {
        if let Ok(val) = parse_json(raw) {
            if let Some(src) = val.get("source").and_then(JsonVal::as_str) {
                let max_p = val
                    .get("maxPassages")
                    .and_then(JsonVal::as_i64)
                    .map(|n| n.max(0) as usize)
                    .unwrap_or(DEFAULT_ATLAS_MAX_PASSAGES);
                return write_output(&build_leaf_atlas_json(src, max_p));
            }
        }
    }
    write_output(&build_leaf_atlas_json(raw, DEFAULT_ATLAS_MAX_PASSAGES))
}
