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
char *interleaf_order_document(const char *input_json);
char *interleaf_evaluate_query(const char *input_json);
char *interleaf_validate_where(const char *expr);
char *interleaf_combine_documents(const char *input_json);
char *interleaf_merge_leaf_for_sync(const char *input_json);
char *interleaf_import_to_leaf(const char *input_json);
char *interleaf_export_markdown(const char *input_json);
char *interleaf_export_html(const char *input_json);
char *interleaf_export_csv(const char *source);
char *interleaf_export_json(const char *source);
char *interleaf_eng_verse_counts(void);

#ifdef __cplusplus
}
#endif

#endif /* INTERLEAF_FFI_H */
