use interleaf_core::bridge::{
    apply_tag_rules_json, build_leaf_atlas_request_json, build_verse_range_json,
    combine_documents_json, compare_canonical_ref_json, describe_leaf_commit_json,
    engrave_scripture_label_json, evaluate_query_json, evaluate_rules_json, expand_ref_json,
    find_phrase_spans_json, format_usize_json, has_semantic_leaf_changes_json,
    merge_documents_json, merge_leaf_for_sync_json, normalize_tag_str, order_document_json,
    parse_ref_json, prepare_semantic_leaf_diff_pair_json, ref_in_scope_json,
    resolve_commit_message_json, serialize_document_json, validate_proposal_json,
    validate_where_result, SearchEngineCache,
};
use interleaf_core::{
    apply_mutation_json_with_corpus, books_catalog_json, canonicalize_document,
    complete_leaf_with_search_json, eng_verse_counts_json, format_document, guide_query_json,
    human_ref_label, lift_query, parse_document, parse_query_parts_json,
    safe_canonicalize_document, search_error_json, CorpusIndex, LayerIndexStore,
};
use interleaf_import::bridge::{
    embed_leaf_container_json, export_html_json, export_markdown_json,
    extract_leaf_container_json, import_to_leaf_json,
};
use interleaf_import::{export_to_csv, export_to_json};
use std::ffi::{CStr, CString};
use std::os::raw::c_char;
use std::sync::{Mutex, OnceLock, RwLock};

static CORPUS: OnceLock<RwLock<Option<CorpusIndex>>> = OnceLock::new();
static SEARCH: OnceLock<Mutex<SearchEngineCache>> = OnceLock::new();
static LAYERS: OnceLock<RwLock<LayerIndexStore>> = OnceLock::new();

fn corpus_lock() -> &'static RwLock<Option<CorpusIndex>> {
    CORPUS.get_or_init(|| RwLock::new(None))
}

fn search_lock() -> &'static Mutex<SearchEngineCache> {
    SEARCH.get_or_init(|| Mutex::new(SearchEngineCache::new()))
}

fn layers_lock() -> &'static RwLock<LayerIndexStore> {
    LAYERS.get_or_init(|| RwLock::new(LayerIndexStore::default()))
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

fn with_corpus<F: FnOnce(Option<&CorpusIndex>) -> String>(f: F) -> *mut c_char {
    let guard = corpus_lock().read().ok();
    let corpus = guard.as_ref().and_then(|g| g.as_ref());
    string_to_cptr(f(corpus))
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
    string_to_cptr(merge_documents_json(cstr_to_str(files_json)))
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
    string_to_cptr(has_semantic_leaf_changes_json(cstr_to_str(input_json)).to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_prepare_semantic_leaf_diff_pair(
    input_json: *const c_char,
) -> *mut c_char {
    string_to_cptr(prepare_semantic_leaf_diff_pair_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_describe_leaf_commit(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(describe_leaf_commit_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_resolve_commit_message(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(resolve_commit_message_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_serialize_document(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(serialize_document_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_order_document(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(order_document_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_load_corpus(tsv: *const c_char) -> *mut c_char {
    let index = CorpusIndex::from_tsv(cstr_to_str(tsv));
    let count = index.len();
    if let Ok(mut guard) = corpus_lock().write() {
        *guard = if count == 0 { None } else { Some(index) };
    }
    if let Ok(mut search) = search_lock().lock() {
        search.invalidate();
    }
    string_to_cptr(format_usize_json(count))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_evaluate_query(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    with_corpus(|corpus| evaluate_query_json(raw, corpus))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_evaluate_rules(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    with_corpus(|corpus| evaluate_rules_json(raw, corpus))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_apply_tag_rules(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    with_corpus(|corpus| apply_tag_rules_json(raw, corpus))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_validate_where(expr: *const c_char) -> *mut c_char {
    string_to_cptr(validate_where_result(cstr_to_str(expr)))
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
pub extern "C" fn interleaf_guide_query(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(guide_query_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_apply_mutation(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    with_corpus(|corpus| apply_mutation_json_with_corpus(raw, corpus))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_books_catalog() -> *mut c_char {
    string_to_cptr(books_catalog_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_parse_ref(raw: *const c_char) -> *mut c_char {
    string_to_cptr(parse_ref_json(cstr_to_str(raw)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_expand_ref(raw: *const c_char) -> *mut c_char {
    string_to_cptr(expand_ref_json(cstr_to_str(raw)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_ref_in_scope(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(ref_in_scope_json(cstr_to_str(input_json)).to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_human_ref_label(raw: *const c_char) -> *mut c_char {
    string_to_cptr(human_ref_label(cstr_to_str(raw)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_normalize_tag(raw: *const c_char) -> *mut c_char {
    string_to_cptr(normalize_tag_str(cstr_to_str(raw)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_compare_canonical_ref(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(compare_canonical_ref_json(cstr_to_str(input_json)).to_string())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_build_verse_range(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(build_verse_range_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_combine_documents(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(combine_documents_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_merge_leaf_for_sync(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(merge_leaf_for_sync_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_import_to_leaf(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(import_to_leaf_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_export_markdown(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(export_markdown_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_export_html(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(export_html_json(cstr_to_str(input_json)))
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
pub extern "C" fn interleaf_extract_leaf_container(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(extract_leaf_container_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_embed_leaf_container(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(embed_leaf_container_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_eng_verse_counts() -> *mut c_char {
    string_to_cptr(eng_verse_counts_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_complete_leaf(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let corpus_guard = corpus_lock().read().ok();
    let mut search_guard = search_lock().lock().ok();
    let out = complete_leaf_with_search_json(
        raw,
        corpus_guard.as_deref().and_then(|c| c.as_ref()),
        search_guard.as_deref_mut(),
    );
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_load_search_pack(pack_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(pack_json);
    let out = match search_lock().lock() {
        Ok(mut search) => search.load_pack_json(raw),
        Err(_) => r#"{"ok":false,"error":"Search lock poisoned"}"#.to_string(),
    };
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_search_scripture(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let corpus_guard = match corpus_lock().read() {
        Ok(g) => g,
        Err(_) => return string_to_cptr(search_error_json("Corpus lock poisoned")),
    };
    let Ok(mut search) = search_lock().lock() else {
        return string_to_cptr(search_error_json("Search state lock poisoned"));
    };
    string_to_cptr(search.search_json(corpus_guard.as_ref(), raw))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_register_layer(raw_layer: *const c_char) -> *mut c_char {
    let ok = layers_lock()
        .write()
        .map(|mut store| store.register_raw(cstr_to_str(raw_layer)))
        .unwrap_or(false);
    string_to_cptr(if ok { "1".to_string() } else { String::new() })
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_query_layer(input_json: *const c_char) -> *mut c_char {
    let req = cstr_to_str(input_json);
    with_corpus(|corpus| {
        layers_lock()
            .read()
            .map(|store| store.query_json(req, corpus))
            .unwrap_or_default()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_build_leaf_atlas(input: *const c_char) -> *mut c_char {
    string_to_cptr(build_leaf_atlas_request_json(cstr_to_str(input)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_find_phrase_spans(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(find_phrase_spans_json(cstr_to_str(input_json)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_validate_proposal(source: *const c_char) -> *mut c_char {
    string_to_cptr(validate_proposal_json(cstr_to_str(source)))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_convert_draft_blocks(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let corpus_guard = match corpus_lock().read() {
        Ok(g) => g,
        Err(_) => {
            return string_to_cptr(
                r#"{"source":"","preview":"","convertedBlocks":0,"convertedArtifacts":0,"remainingBlocks":0,"changed":false,"hasElidedProse":false,"paraphraseLinks":[]}"#
                    .to_string(),
            )
        }
    };
    let Ok(mut search) = search_lock().lock() else {
        return string_to_cptr(
            r#"{"source":"","preview":"","convertedBlocks":0,"convertedArtifacts":0,"remainingBlocks":0,"changed":false,"hasElidedProse":false,"paraphraseLinks":[]}"#
                .to_string(),
        );
    };
    string_to_cptr(search.convert_draft_blocks_json(corpus_guard.as_ref(), raw))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_load_extract_pack(pack_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(pack_json);
    let out = match search_lock().lock() {
        Ok(mut search) => search.load_extract_pack_json(raw),
        Err(_) => r#"{"ok":false,"error":"Search lock poisoned"}"#.to_string(),
    };
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_extract_spans(text: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(text);
    let out = match search_lock().lock() {
        Ok(search) => search.extract_spans_json(raw),
        Err(_) => r#"{"ok":false,"error":"Search lock poisoned","wordCount":0,"spans":[]}"#
            .to_string(),
    };
    string_to_cptr(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_plan_capture(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let corpus_guard = match corpus_lock().read() {
        Ok(g) => g,
        Err(_) => {
            return string_to_cptr(
                r#"{"ok":false,"upgradedCount":0,"xrefCount":0,"plan":{}}"#.to_string(),
            )
        }
    };
    let Ok(mut search) = search_lock().lock() else {
        return string_to_cptr(
            r#"{"ok":false,"upgradedCount":0,"xrefCount":0,"plan":{}}"#.to_string(),
        );
    };
    string_to_cptr(search.plan_capture_json(corpus_guard.as_ref(), raw))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_engrave_scripture_label(input_json: *const c_char) -> *mut c_char {
    string_to_cptr(engrave_scripture_label_json(cstr_to_str(input_json)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_parse_format_and_mutations() {
        let src =
            CString::new("by human:dylan\n@ROM.8.1\n  mark gold \"no condemnation\"\n").unwrap();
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

        let mut_req = CString::new(
            r#"{"op":"applyGuiMark","source":"by human:dylan\n","ref":"ROM.8.1","style":"blue","actor":"human:dylan"}"#,
        )
        .unwrap();
        let mut_ptr = interleaf_apply_mutation(mut_req.as_ptr());
        let mutated = unsafe { CStr::from_ptr(mut_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(mut_ptr);
        assert!(mutated.contains("@ROM.8.1\n  mark blue"));

        let phrase_req = CString::new(
            r#"{"text":"Therefore, there is now no condemnation.","quote":"no "}"#,
        )
        .unwrap();
        let phrase_ptr = interleaf_find_phrase_spans(phrase_req.as_ptr());
        let phrase_out = unsafe { CStr::from_ptr(phrase_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(phrase_ptr);
        assert_eq!(phrase_out, r#"[{"start":24,"end":26}]"#);

        let conv_req = CString::new(
            r#"{"source":"by human:dylan\n\n:::\nRom 8:28 - All things work together for good.\n:::\n","today":"2026-12-20"}"#,
        )
        .unwrap();
        let conv_ptr = interleaf_convert_draft_blocks(conv_req.as_ptr());
        let conv_out = unsafe { CStr::from_ptr(conv_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(conv_ptr);
        assert!(conv_out.contains("@ROM.8.28"));
        assert!(conv_out.contains("via tool:convert"));

        // PNG + PDF container embed & extract over C-FFI JSON ABI
        let tiny_pdf_b64 = interleaf_import::encode_base64(
            b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n186\n%%EOF\n",
        );
        let embed_req = CString::new(format!(
            r#"{{"bytesBase64":"{tiny_pdf_b64}","leaf":"by human:dylan\n@ROM.8.1\n  mark gold\n","filename":"romans-8.leaf"}}"#
        ))
        .unwrap();
        let embed_ptr = interleaf_embed_leaf_container(embed_req.as_ptr());
        let embed_out = unsafe { CStr::from_ptr(embed_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(embed_ptr);
        assert!(embed_out.contains("\"ok\":true") && embed_out.contains("\"format\":\"pdf\""));
        let b64_marker = "\"bytesBase64\":\"";
        let b64_start = embed_out.find(b64_marker).unwrap() + b64_marker.len();
        let b64_end = b64_start + embed_out[b64_start..].find('"').unwrap();
        let stamped_b64 = &embed_out[b64_start..b64_end];
        let ext_req = CString::new(format!(r#"{{"bytesBase64":"{stamped_b64}"}}"#)).unwrap();
        let ext_ptr = interleaf_extract_leaf_container(ext_req.as_ptr());
        let ext_out = unsafe { CStr::from_ptr(ext_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(ext_ptr);
        assert!(ext_out.contains("\"ok\":true") && ext_out.contains("@ROM.8.1") && ext_out.contains("romans-8.leaf"));

        // Single-source Scripture Label SVG & JSON over C-FFI
        let lbl_req = CString::new(
            r#"{"format":"json","source":"by human:dylan\n@ROM.8.1\n  mark gold #grace\n"}"#,
        )
        .unwrap();
        let lbl_ptr = interleaf_engrave_scripture_label(lbl_req.as_ptr());
        let lbl_out = unsafe { CStr::from_ptr(lbl_ptr) }.to_str().unwrap().to_string();
        interleaf_free_string(lbl_ptr);
        assert!(lbl_out.contains("\"schema\":\"interleaf.scripture-label.v1\""));
    }
}
