#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "interleaf_ffi.h"

/*
 * Zero-dependency C99 JNI shim for bible.interleaf.InterleafNative.
 *
 * Uses raw UTF-8 jbyteArray arguments/returns instead of JNI Modified UTF-8
 * jstring APIs so arbitrary 4-byte Unicode characters (emojis, rare scripts)
 * never trigger Android ART Modified-UTF-8 aborts.
 */

static jbyteArray to_jbytes_and_free(JNIEnv *env, char *out) {
    if (!out) {
        return (*env)->NewByteArray(env, 0);
    }
    size_t len = strlen(out);
    jsize jlen = (len > (size_t)INT32_MAX) ? INT32_MAX : (jsize)len;
    jbyteArray arr = (*env)->NewByteArray(env, jlen);
    if (arr && jlen > 0) {
        (*env)->SetByteArrayRegion(env, arr, 0, jlen, (const jbyte *)out);
    }
    interleaf_free_string(out);
    return arr;
}

static jbyteArray call_ffi_bytes0(JNIEnv *env, char *(*fn)(void)) {
    return to_jbytes_and_free(env, fn());
}

static jbyteArray call_ffi_bytes1(JNIEnv *env, jbyteArray input, char *(*fn)(const char *)) {
    if (!input) {
        return to_jbytes_and_free(env, fn(""));
    }
    jsize len = (*env)->GetArrayLength(env, input);
    if (len <= 0) {
        return to_jbytes_and_free(env, fn(""));
    }
    char *buf = (char *)malloc((size_t)len + 1u);
    if (!buf) {
        return (*env)->NewByteArray(env, 0);
    }
    (*env)->GetByteArrayRegion(env, input, 0, len, (jbyte *)buf);
    for (jsize i = 0; i < len; ++i) {
        if (buf[i] == '\0') {
            buf[i] = ' ';
        }
    }
    buf[len] = '\0';
    char *out = fn(buf);
    free(buf);
    return to_jbytes_and_free(env, out);
}

#define LEAF_JNI_FN0(java_name, ffi_fn)                                              \
    JNIEXPORT jbyteArray JNICALL                                                     \
    Java_bible_interleaf_InterleafNative_##java_name(JNIEnv *env, jclass clazz) {    \
        (void)clazz;                                                                 \
        return call_ffi_bytes0(env, ffi_fn);                                         \
    }

#define LEAF_JNI_FN1(java_name, ffi_fn)                                              \
    JNIEXPORT jbyteArray JNICALL                                                     \
    Java_bible_interleaf_InterleafNative_##java_name(                                \
        JNIEnv *env, jclass clazz, jbyteArray input) {                               \
        (void)clazz;                                                                 \
        return call_ffi_bytes1(env, input, ffi_fn);                                  \
    }

/* 0-argument FFI exports */
LEAF_JNI_FN0(booksCatalog, interleaf_books_catalog)
LEAF_JNI_FN0(engVerseCounts, interleaf_eng_verse_counts)

/* 1-argument FFI exports */
LEAF_JNI_FN1(parseDocument, interleaf_parse_document)
LEAF_JNI_FN1(mergeDocuments, interleaf_merge_documents)
LEAF_JNI_FN1(formatDocument, interleaf_format_document)
LEAF_JNI_FN1(canonicalizeDocument, interleaf_canonicalize_document)
LEAF_JNI_FN1(safeCanonicalizeDocument, interleaf_safe_canonicalize_document)
LEAF_JNI_FN1(hasSemanticLeafChanges, interleaf_has_semantic_leaf_changes)
LEAF_JNI_FN1(prepareSemanticLeafDiffPair, interleaf_prepare_semantic_leaf_diff_pair)
LEAF_JNI_FN1(describeLeafCommit, interleaf_describe_leaf_commit)
LEAF_JNI_FN1(resolveCommitMessage, interleaf_resolve_commit_message)
LEAF_JNI_FN1(serializeDocument, interleaf_serialize_document)
LEAF_JNI_FN1(orderDocument, interleaf_order_document)
LEAF_JNI_FN1(loadCorpus, interleaf_load_corpus)
LEAF_JNI_FN1(evaluateQuery, interleaf_evaluate_query)
LEAF_JNI_FN1(evaluateRules, interleaf_evaluate_rules)
LEAF_JNI_FN1(applyTagRules, interleaf_apply_tag_rules)
LEAF_JNI_FN1(validateWhere, interleaf_validate_where)
LEAF_JNI_FN1(liftQuery, interleaf_lift_query)
LEAF_JNI_FN1(parseQueryParts, interleaf_parse_query_parts)
LEAF_JNI_FN1(guideQuery, interleaf_guide_query)
LEAF_JNI_FN1(applyMutation, interleaf_apply_mutation)
LEAF_JNI_FN1(parseRef, interleaf_parse_ref)
LEAF_JNI_FN1(expandRef, interleaf_expand_ref)
LEAF_JNI_FN1(refInScope, interleaf_ref_in_scope)
LEAF_JNI_FN1(humanRefLabel, interleaf_human_ref_label)
LEAF_JNI_FN1(normalizeTag, interleaf_normalize_tag)
LEAF_JNI_FN1(compareCanonicalRef, interleaf_compare_canonical_ref)
LEAF_JNI_FN1(buildVerseRange, interleaf_build_verse_range)
LEAF_JNI_FN1(combineDocuments, interleaf_combine_documents)
LEAF_JNI_FN1(mergeLeafForSync, interleaf_merge_leaf_for_sync)
LEAF_JNI_FN1(importToLeaf, interleaf_import_to_leaf)
LEAF_JNI_FN1(exportMarkdown, interleaf_export_markdown)
LEAF_JNI_FN1(exportHtml, interleaf_export_html)
LEAF_JNI_FN1(exportCsv, interleaf_export_csv)
LEAF_JNI_FN1(exportJson, interleaf_export_json)
LEAF_JNI_FN1(extractLeafContainer, interleaf_extract_leaf_container)
LEAF_JNI_FN1(embedLeafContainer, interleaf_embed_leaf_container)
LEAF_JNI_FN1(completeLeaf, interleaf_complete_leaf)
LEAF_JNI_FN1(loadSearchPack, interleaf_load_search_pack)
LEAF_JNI_FN1(searchScripture, interleaf_search_scripture)
LEAF_JNI_FN1(registerLayer, interleaf_register_layer)
LEAF_JNI_FN1(queryLayer, interleaf_query_layer)
LEAF_JNI_FN1(buildLeafAtlas, interleaf_build_leaf_atlas)
LEAF_JNI_FN1(findPhraseSpans, interleaf_find_phrase_spans)
LEAF_JNI_FN1(validateProposal, interleaf_validate_proposal)
LEAF_JNI_FN1(convertDraftBlocks, interleaf_convert_draft_blocks)
LEAF_JNI_FN1(loadExtractPack, interleaf_load_extract_pack)
LEAF_JNI_FN1(extractSpans, interleaf_extract_spans)
LEAF_JNI_FN1(planCapture, interleaf_plan_capture)
LEAF_JNI_FN1(engraveScriptureLabel, interleaf_engrave_scripture_label)
