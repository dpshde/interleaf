#ifndef INTERLEAF_FFI_H
#define INTERLEAF_FFI_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

void interleaf_free_string(char *ptr);

char *interleaf_parse_document(const char *source);
char *interleaf_merge_documents(const char *files_json);
char *interleaf_format_document(const char *source);
char *interleaf_canonicalize_document(const char *source);
char *interleaf_safe_canonicalize_document(const char *source);
char *interleaf_has_semantic_leaf_changes(const char *input_json);
char *interleaf_prepare_semantic_leaf_diff_pair(const char *input_json);
char *interleaf_describe_leaf_commit(const char *input_json);
char *interleaf_resolve_commit_message(const char *input_json);
char *interleaf_serialize_document(const char *input_json);
char *interleaf_order_document(const char *input_json);
char *interleaf_load_corpus(const char *tsv);
char *interleaf_evaluate_query(const char *input_json);
char *interleaf_evaluate_rules(const char *input_json);
char *interleaf_apply_tag_rules(const char *input_json);
char *interleaf_validate_where(const char *expr);
char *interleaf_lift_query(const char *raw);
char *interleaf_parse_query_parts(const char *raw);
char *interleaf_guide_query(const char *input_json);
char *interleaf_apply_mutation(const char *input_json);
char *interleaf_books_catalog(void);
char *interleaf_parse_ref(const char *raw);
char *interleaf_expand_ref(const char *raw);
char *interleaf_ref_in_scope(const char *input_json);
char *interleaf_human_ref_label(const char *raw);
char *interleaf_normalize_tag(const char *raw);
char *interleaf_compare_canonical_ref(const char *input_json);
char *interleaf_build_verse_range(const char *input_json);
char *interleaf_combine_documents(const char *input_json);
char *interleaf_merge_leaf_for_sync(const char *input_json);
char *interleaf_import_to_leaf(const char *input_json);
char *interleaf_export_markdown(const char *input_json);
char *interleaf_export_html(const char *input_json);
char *interleaf_export_csv(const char *source);
char *interleaf_export_json(const char *source);
char *interleaf_extract_leaf_container(const char *input_json);
char *interleaf_embed_leaf_container(const char *input_json);
char *interleaf_eng_verse_counts(void);
char *interleaf_complete_leaf(const char *input_json);
char *interleaf_load_search_pack(const char *pack_json);
char *interleaf_search_scripture(const char *input_json);
char *interleaf_register_layer(const char *raw_layer);
char *interleaf_query_layer(const char *input_json);
char *interleaf_build_leaf_atlas(const char *input);
char *interleaf_find_phrase_spans(const char *input_json);
char *interleaf_validate_proposal(const char *source);
char *interleaf_convert_draft_blocks(const char *input_json);
char *interleaf_load_extract_pack(const char *pack_json);
char *interleaf_extract_spans(const char *text);
char *interleaf_plan_capture(const char *input_json);
char *interleaf_engrave_scripture_label(const char *input_json);

#ifdef __cplusplus
}
#endif

#endif /* INTERLEAF_FFI_H */
