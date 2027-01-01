#[cfg(feature = "full")]
use interleaf_core::bridge::{
    build_leaf_atlas_request_json, engrave_scripture_label_json, SearchEngineCache,
};
use interleaf_core::bridge::{
    apply_tag_rules_json, build_verse_range_json, combine_documents_json,
    compare_canonical_ref_json, describe_leaf_commit_json, evaluate_query_json,
    evaluate_rules_json, expand_ref_json, find_phrase_spans_json, format_usize_json,
    has_semantic_leaf_changes_json, merge_documents_json, merge_leaf_for_sync_json,
    normalize_tag_str, order_document_json, parse_ref_json,
    prepare_semantic_leaf_diff_pair_json, ref_in_scope_json, resolve_commit_message_json,
    serialize_document_json, validate_proposal_json, validate_where_result,
};
#[cfg(feature = "full")]
use interleaf_core::complete_leaf_with_search_json;
use interleaf_core::{
    apply_mutation_json_with_corpus, books_catalog_json, canonicalize_document,
    eng_verse_counts_json, format_document, guide_query_json, human_ref_label, lift_query,
    parse_document, parse_query_parts_json, safe_canonicalize_document, CorpusIndex,
    LayerIndexStore,
};
#[cfg(feature = "full")]
use interleaf_import::bridge::{
    detect_import_format_json, embed_leaf_container_json, export_html_json, export_markdown_json,
    export_obsidian_json, extract_leaf_container_json, import_to_leaf_json,
    map_color_to_style_json, normalize_date_str, normalize_external_ref_json,
};
#[cfg(feature = "full")]
use interleaf_import::{export_to_csv, export_to_json};
use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::cell::{Cell, RefCell};

thread_local! {
    static LAST_LEN: Cell<usize> = const { Cell::new(0) };
    static CORPUS: RefCell<Option<CorpusIndex>> = const { RefCell::new(None) };
    #[cfg(feature = "full")]
    static SEARCH: RefCell<SearchEngineCache> = const { RefCell::new(SearchEngineCache::new()) };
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

/// Transfers ownership of an already-allocated `String` across the WASM boundary
/// via `Box<[u8]>` (exact `Layout::from_size_align(len, 1)` matching `dealloc`)
/// to avoid a redundant second allocation and full-buffer `memcpy`.
fn write_output_owned(s: String) -> *mut u8 {
    let bytes = s.into_bytes();
    let len = bytes.len();
    LAST_LEN.with(|c| c.set(len));
    if len == 0 {
        return std::ptr::null_mut();
    }
    let boxed: Box<[u8]> = bytes.into_boxed_slice();
    Box::into_raw(boxed) as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_parse_document(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(parse_document(read_input(ptr, len)).to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_merge_documents(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(merge_documents_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_validate_where(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(validate_where_result(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_lift_query(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(lift_query(read_input(ptr, len)).unwrap_or_default())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_parse_query_parts(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(parse_query_parts_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_guide_query(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(guide_query_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_load_corpus(ptr: *const u8, len: usize) -> *mut u8 {
    let index = CorpusIndex::from_tsv(read_input(ptr, len));
    let count = index.len();
    CORPUS.with(|c| {
        *c.borrow_mut() = if count == 0 { None } else { Some(index) };
    });
    #[cfg(feature = "full")]
    SEARCH.with(|s| s.borrow_mut().invalidate());
    write_output_owned(format_usize_json(count))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_evaluate_query(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| evaluate_query_json(raw, c.borrow().as_ref()));
    write_output_owned(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_evaluate_rules(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| evaluate_rules_json(raw, c.borrow().as_ref()));
    write_output_owned(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_apply_tag_rules(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| apply_tag_rules_json(raw, c.borrow().as_ref()));
    write_output_owned(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_apply_mutation(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| apply_mutation_json_with_corpus(raw, c.borrow().as_ref()));
    write_output_owned(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_books_catalog(_ptr: *const u8, _len: usize) -> *mut u8 {
    write_output_owned(books_catalog_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_parse_ref(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(parse_ref_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_expand_ref(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(expand_ref_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_ref_in_scope(ptr: *const u8, len: usize) -> *mut u8 {
    write_output(ref_in_scope_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_human_ref_label(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(human_ref_label(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_normalize_tag(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(normalize_tag_str(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_compare_canonical_ref(ptr: *const u8, len: usize) -> *mut u8 {
    write_output(compare_canonical_ref_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_build_verse_range(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(build_verse_range_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_merge_leaf_for_sync(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(merge_leaf_for_sync_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_format_document(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(format_document(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_canonicalize_document(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(canonicalize_document(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_safe_canonicalize_document(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(safe_canonicalize_document(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_has_semantic_leaf_changes(ptr: *const u8, len: usize) -> *mut u8 {
    write_output(has_semantic_leaf_changes_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_prepare_semantic_leaf_diff_pair(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(prepare_semantic_leaf_diff_pair_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_describe_leaf_commit(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(describe_leaf_commit_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_resolve_commit_message(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(resolve_commit_message_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_serialize_document(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(serialize_document_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_order_document(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(order_document_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_combine_documents(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(combine_documents_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_detect_import_format(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(detect_import_format_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_map_color_to_style(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(map_color_to_style_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_normalize_date(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(normalize_date_str(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_normalize_external_ref(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(normalize_external_ref_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_import_to_leaf(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(import_to_leaf_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_markdown(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(export_markdown_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_obsidian(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(export_obsidian_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_html(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(export_html_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_csv(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(export_to_csv(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_json(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(export_to_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_extract_leaf_container(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(extract_leaf_container_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_embed_leaf_container(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(embed_leaf_container_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_eng_verse_counts(_ptr: *const u8, _len: usize) -> *mut u8 {
    write_output_owned(eng_verse_counts_json())
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_complete_leaf(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| {
        let corpus_ref = c.borrow();
        SEARCH.with(|s| {
            let mut search_ref = s.borrow_mut();
            complete_leaf_with_search_json(raw, corpus_ref.as_ref(), Some(&mut *search_ref))
        })
    });
    write_output_owned(out)
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_load_search_pack(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = SEARCH.with(|s| s.borrow_mut().load_pack_json(raw));
    write_output_owned(out)
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_search_scripture(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| {
        let corpus_ref = c.borrow();
        SEARCH.with(|s| s.borrow_mut().search_json(corpus_ref.as_ref(), raw))
    });
    write_output_owned(out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_register_layer(ptr: *const u8, len: usize) -> *mut u8 {
    let ok = LAYERS.with(|l| l.borrow_mut().register_raw(read_input(ptr, len)));
    write_output(if ok { "1" } else { "" })
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_query_layer(ptr: *const u8, len: usize) -> *mut u8 {
    let req = read_input(ptr, len);
    let out = CORPUS.with(|c| LAYERS.with(|l| l.borrow().query_json(req, c.borrow().as_ref())));
    write_output_owned(out)
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_build_leaf_atlas(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(build_leaf_atlas_request_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_find_phrase_spans(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(find_phrase_spans_json(read_input(ptr, len)))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_validate_proposal(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(validate_proposal_json(read_input(ptr, len)))
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_convert_draft_blocks(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| {
        let corpus_ref = c.borrow();
        SEARCH.with(|s| s.borrow_mut().convert_draft_blocks_json(corpus_ref.as_ref(), raw))
    });
    write_output_owned(out)
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_load_extract_pack(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = SEARCH.with(|s| s.borrow_mut().load_extract_pack_json(raw));
    write_output_owned(out)
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_extract_spans(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = SEARCH.with(|s| s.borrow().extract_spans_json(raw));
    write_output_owned(out)
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_plan_capture(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let out = CORPUS.with(|c| {
        let corpus_ref = c.borrow();
        SEARCH.with(|s| s.borrow_mut().plan_capture_json(corpus_ref.as_ref(), raw))
    });
    write_output_owned(out)
}

#[cfg(feature = "full")]
#[unsafe(no_mangle)]
pub extern "C" fn wasm_engrave_scripture_label(ptr: *const u8, len: usize) -> *mut u8 {
    write_output_owned(engrave_scripture_label_json(read_input(ptr, len)))
}
