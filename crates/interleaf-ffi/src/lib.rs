use interleaf_core::json::{parse_json, JsonVal};
use interleaf_core::{
    canonicalize_document, combine_documents_to_source, eng_book_verse_counts, evaluate_query,
    format_document, merge_documents, merge_leaf_for_sync, order_document_with_history,
    parse_document, validate_where_expr, CombineOptions, CommitHistorySnapshot, LeafSourceFile,
    OrderMode, BOOKS,
};
use interleaf_import::{
    export_to_csv, export_to_html, export_to_json, export_to_markdown, import_to_leaf,
    ExportMarkdownOptions, ImportOptions,
};
use std::ffi::{CStr, CString};
use std::os::raw::c_char;

fn cstr_to_str<'a>(ptr: *const c_char) -> &'a str {
    if ptr.is_null() {
        return "";
    }
    unsafe { CStr::from_ptr(ptr) }.to_str().unwrap_or("")
}

fn string_to_cptr(s: String) -> *mut c_char {
    // Strip interior NUL bytes if any so CString never panics
    let sanitized = if s.as_bytes().contains(&0) {
        s.replace('\0', "")
    } else {
        s
    };
    CString::new(sanitized)
        .unwrap_or_else(|_| CString::new("").unwrap())
        .into_raw()
}

fn push_hex4(out: &mut String, v: u32) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    out.push_str("\\u");
    out.push(HEX[((v >> 12) & 0xf) as usize] as char);
    out.push(HEX[((v >> 8) & 0xf) as usize] as char);
    out.push(HEX[((v >> 4) & 0xf) as usize] as char);
    out.push(HEX[(v & 0xf) as usize] as char);
}

fn push_usize(out: &mut String, mut n: usize) {
    if n == 0 {
        out.push('0');
        return;
    }
    let mut buf = [0u8; 20];
    let mut i = 20;
    while n > 0 {
        i -= 1;
        buf[i] = b'0' + (n % 10) as u8;
        n /= 10;
    }
    out.push_str(unsafe { std::str::from_utf8_unchecked(&buf[i..]) });
}

fn push_json_escaped(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => push_hex4(out, c as u32),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn parse_commit_history(val: Option<&JsonVal>) -> Vec<CommitHistorySnapshot> {
    val.and_then(JsonVal::as_arr)
        .map(|arr| {
            arr.iter()
                .map(|c| CommitHistorySnapshot {
                    timestamp_sec: c.get("timestampSec").and_then(JsonVal::as_i64).unwrap_or(0),
                    source: c
                        .get("source")
                        .and_then(JsonVal::as_str)
                        .unwrap_or("")
                        .to_string(),
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_export_md_opts(val: Option<&JsonVal>, default_obsidian: bool) -> ExportMarkdownOptions {
    let base = if default_obsidian {
        ExportMarkdownOptions::obsidian_default()
    } else {
        ExportMarkdownOptions::markdown_default()
    };
    let Some(o) = val else { return base };
    ExportMarkdownOptions {
        wikilinks: o
            .get("wikilinks")
            .and_then(JsonVal::as_bool)
            .unwrap_or(base.wikilinks),
        include_rules: o
            .get("includeRules")
            .and_then(JsonVal::as_bool)
            .unwrap_or(base.include_rules),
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
    let src = cstr_to_str(source);
    let doc = parse_document(src);
    string_to_cptr(doc.to_json())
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
        })
        .unwrap_or_default();
    let doc = merge_documents(&files);
    string_to_cptr(doc.to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_format_document(source: *const c_char) -> *mut c_char {
    let src = cstr_to_str(source);
    string_to_cptr(format_document(src))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_canonicalize_document(source: *const c_char) -> *mut c_char {
    let src = cstr_to_str(source);
    string_to_cptr(canonicalize_document(src))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_order_document(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(String::new());
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let mode_str = val
        .get("mode")
        .and_then(JsonVal::as_str)
        .unwrap_or("canonical");
    let mode = OrderMode::parse(mode_str).unwrap_or(OrderMode::Canonical);
    let history = parse_commit_history(val.get("commitHistory"));
    string_to_cptr(order_document_with_history(src, mode, &history))
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_evaluate_query(input_json: *const c_char) -> *mut c_char {
    let raw = cstr_to_str(input_json);
    let Ok(val) = parse_json(raw) else {
        return string_to_cptr(
            r#"{"ok":false,"error":"Invalid query input JSON","target":"artifacts","groupBy":null,"orderBy":null,"limit":null,"total":0,"count":0,"items":[]}"#
                .to_string(),
        );
    };
    let query = val.get("query").and_then(JsonVal::as_str).unwrap_or("");
    let doc = if let Some(arr) = val.get("files").and_then(JsonVal::as_arr) {
        let files: Vec<LeafSourceFile> = arr
            .iter()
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
            .collect();
        merge_documents(&files)
    } else {
        let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
        parse_document(src)
    };
    let res = evaluate_query(query, &doc);
    string_to_cptr(res.to_json())
}

#[unsafe(no_mangle)]
pub extern "C" fn interleaf_validate_where(expr: *const c_char) -> *mut c_char {
    let s = cstr_to_str(expr);
    match validate_where_expr(s) {
        Ok(()) => string_to_cptr(String::new()),
        Err(e) => string_to_cptr(e),
    }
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
        })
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
        date: opts_val
            .and_then(|o| o.get("date"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        extra_tags: opts_val
            .and_then(|o| o.get("extraTags"))
            .and_then(JsonVal::as_arr)
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            })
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
        commit_history: parse_commit_history(opts_val.and_then(|o| o.get("commitHistory"))),
    };
    let res = combine_documents_to_source(&files, &opts);
    let mut json = String::with_capacity(res.source.len() + 128);
    json.push_str("{\"source\":");
    push_json_escaped(&mut json, &res.source);
    json.push_str(",\"added\":");
    push_usize(&mut json, res.added);
    json.push_str(",\"skippedDuplicates\":");
    push_usize(&mut json, res.skipped_duplicates);
    json.push_str(",\"filesMerged\":");
    push_usize(&mut json, res.files_merged);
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
    push_usize(&mut json, res.stats.kept_local);
    json.push_str(",\"keptRemote\":");
    push_usize(&mut json, res.stats.kept_remote);
    json.push_str(",\"respectedDeletions\":");
    push_usize(&mut json, res.stats.respected_deletions);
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
        format: opts_val
            .and_then(|o| o.get("format"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        filename: opts_val
            .and_then(|o| o.get("filename"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        by: opts_val
            .and_then(|o| o.get("by"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        title: opts_val
            .and_then(|o| o.get("title"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        default_style: opts_val
            .and_then(|o| o.get("defaultStyle"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        default_tr: opts_val
            .and_then(|o| o.get("defaultTr"))
            .and_then(JsonVal::as_str)
            .map(str::to_string),
        extra_tags: opts_val
            .and_then(|o| o.get("extraTags"))
            .and_then(JsonVal::as_arr)
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        tag_from_filename: opts_val
            .and_then(|o| o.get("tagFromFilename"))
            .and_then(JsonVal::as_bool)
            .unwrap_or(false),
        min_votes: opts_val
            .and_then(|o| o.get("minVotes"))
            .and_then(JsonVal::as_i64)
            .unwrap_or(0),
    };
    let res = import_to_leaf(content, &opts);
    let mut json = String::with_capacity(res.source.len() + 192);
    json.push_str("{\"format\":");
    push_json_escaped(&mut json, &res.format);
    json.push_str(",\"source\":");
    push_json_escaped(&mut json, &res.source);
    json.push_str(",\"importedMarks\":");
    push_usize(&mut json, res.imported_marks);
    json.push_str(",\"importedNotes\":");
    push_usize(&mut json, res.imported_notes);
    json.push_str(",\"importedXrefs\":");
    push_usize(&mut json, res.imported_xrefs);
    json.push_str(",\"importedReads\":");
    push_usize(&mut json, res.imported_reads);
    json.push_str(",\"skipped\":");
    push_usize(&mut json, res.skipped);
    json.push_str(",\"warnings\":[");
    for (i, w) in res.warnings.iter().enumerate() {
        if i > 0 {
            json.push(',');
        }
        push_json_escaped(&mut json, w);
    }
    json.push_str("]}");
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
                push_usize(&mut json, v as usize);
            }
            json.push(']');
        }
    }
    json.push('}');
    string_to_cptr(json)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_parse_and_format() {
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
    }
}
