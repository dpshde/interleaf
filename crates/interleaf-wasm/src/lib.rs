use interleaf_core::json::{parse_json, JsonVal};
use interleaf_core::{
    canonicalize_document, combine_documents_to_source, eng_book_verse_counts,
    evaluate_query_with_corpus, format_document, lift_query, merge_documents, merge_leaf_for_sync,
    order_document_with_history, parse_actor, parse_document, serialize_document,
    validate_where_expr, ActorKind, Artifact, Blame, ChainDef, CombineOptions,
    CommitHistorySnapshot, CorpusVerse, DocHeader, LeafSourceFile, OrderMode, ParsedDocument,
    RuleDef, BOOKS,
};
use interleaf_import::{
    detect_import_format, export_to_csv, export_to_html, export_to_json, export_to_markdown,
    export_to_obsidian_vault, import_to_leaf, map_color_to_style, normalize_date,
    normalize_external_ref, ExportMarkdownOptions, ImportOptions,
};
use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::cell::{Cell, RefCell};

thread_local! {
    static LAST_LEN: Cell<usize> = const { Cell::new(0) };
    static CORPUS: RefCell<Vec<CorpusVerse>> = const { RefCell::new(Vec::new()) };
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
                    source: c.get("source").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                })
                .collect()
        })
        .unwrap_or_default()
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_parse_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    let doc = parse_document(src);
    write_output(&doc.to_json())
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
    let doc = merge_documents(&files);
    write_output(&doc.to_json())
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
pub extern "C" fn wasm_load_corpus(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let mut verses = Vec::new();
    for line in raw.lines() {
        if let Some((ref_str, text)) = line.split_once('\t') {
            let r = ref_str.trim();
            if !r.is_empty() {
                verses.push(CorpusVerse {
                    ref_str: r.to_string(),
                    text: text.to_string(),
                });
            }
        }
    }
    let count = verses.len();
    CORPUS.with(|c| {
        *c.borrow_mut() = verses;
    });
    let mut out = String::new();
    push_usize(&mut out, count);
    write_output(&out)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_evaluate_query(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output(r#"{"ok":false,"error":"Invalid WASM query input JSON","target":"artifacts","groupBy":null,"orderBy":null,"limit":null,"total":0,"count":0,"items":[]}"#);
    };
    let query = val.get("query").and_then(JsonVal::as_str).unwrap_or("");
    let doc = if let Some(arr) = val.get("files").and_then(JsonVal::as_arr) {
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
    };
    let res = CORPUS.with(|c| {
        let borrowed = c.borrow();
        let corpus_opt = if borrowed.is_empty() { None } else { Some(borrowed.as_slice()) };
        evaluate_query_with_corpus(query, &doc, corpus_opt)
    });
    write_output(&res.to_json())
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
    push_usize(&mut json, res.stats.kept_local);
    json.push_str(",\"keptRemote\":");
    push_usize(&mut json, res.stats.kept_remote);
    json.push_str(",\"respectedDeletions\":");
    push_usize(&mut json, res.stats.respected_deletions);
    json.push_str("}}");
    write_output(&json)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_format_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    let formatted = format_document(src);
    write_output(&formatted)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_canonicalize_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    let canonical = canonicalize_document(src);
    write_output(&canonical)
}

fn json_opt_nonempty(val: Option<&JsonVal>) -> Option<String> {
    val.and_then(JsonVal::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn json_str_vec(val: Option<&JsonVal>) -> Vec<String> {
    val.and_then(JsonVal::as_arr)
        .map(|arr| arr.iter().filter_map(JsonVal::as_str).map(str::to_string).collect())
        .unwrap_or_default()
}

fn json_blame(val: Option<&JsonVal>, default_by: &str) -> Blame {
    let by = val
        .and_then(|b| b.get("by"))
        .and_then(JsonVal::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(default_by)
        .to_string();
    let actor_kind = parse_actor(&by).map(|(k, _)| k).unwrap_or(ActorKind::Human);
    let verified_by = json_opt_nonempty(val.and_then(|b| b.get("verifiedBy")));
    let verified_date = json_opt_nonempty(val.and_then(|b| b.get("verifiedDate")));
    let date = json_opt_nonempty(val.and_then(|b| b.get("date")));
    let status = if actor_kind == ActorKind::Ai && verified_by.is_none() {
        "proposed"
    } else {
        "verified"
    };
    Blame { by, actor_kind, status, verified_by, verified_date, date }
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_serialize_document(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("");
    };
    let default_by = val
        .get("by")
        .and_then(JsonVal::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("human:reader")
        .to_string();
    let header = DocHeader {
        title: json_opt_nonempty(val.get("title")),
        v11n: val
            .get("v11n")
            .and_then(JsonVal::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("eng")
            .to_string(),
        by: Some(default_by.clone()),
        date: json_opt_nonempty(val.get("date")),
    };
    let mut artifacts = Vec::new();
    if let Some(arr) = val.get("artifacts").and_then(JsonVal::as_arr) {
        for item in arr {
            let kind = item.get("kind").and_then(JsonVal::as_str).unwrap_or("");
            let blame = json_blame(item.get("blame"), &default_by);
            match kind {
                "mark" => artifacts.push(Artifact::Mark {
                    line: 0,
                    ref_str: item.get("ref").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                    style: item.get("style").and_then(JsonVal::as_str).unwrap_or("gold").to_string(),
                    quote: json_opt_nonempty(item.get("quote")),
                    tr: json_opt_nonempty(item.get("tr")),
                    tags: json_str_vec(item.get("tags")),
                    computed_tags: Vec::new(),
                    blame,
                    source_file: None,
                }),
                "xref" => {
                    let id = item.get("id").and_then(JsonVal::as_str).unwrap_or("");
                    let from_chain = id.starts_with("chain:")
                        || item.get("fromChain").and_then(JsonVal::as_bool).unwrap_or(false);
                    artifacts.push(Artifact::Xref {
                        line: 0,
                        from: item.get("from").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                        to: item.get("to").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                        bidirectional: item.get("bidirectional").and_then(JsonVal::as_bool).unwrap_or(false),
                        rel: item.get("rel").and_then(JsonVal::as_str).unwrap_or("see").to_string(),
                        blame,
                        from_chain,
                        source_file: None,
                    });
                }
                "note" => artifacts.push(Artifact::Note {
                    line: 0,
                    end_line: 0,
                    ref_str: item.get("ref").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                    text: item.get("text").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                    inline_refs: Vec::new(),
                    tags: json_str_vec(item.get("tags")),
                    computed_tags: Vec::new(),
                    blame,
                    source_file: None,
                }),
                "read" => artifacts.push(Artifact::Read {
                    line: 0,
                    ref_str: item.get("ref").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                    date: item.get("date").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                    plan: json_opt_nonempty(item.get("plan")),
                    tr: json_opt_nonempty(item.get("tr")),
                    blame,
                    source_file: None,
                }),
                _ => {}
            }
        }
    }
    let mut chains = Vec::new();
    if let Some(arr) = val.get("chains").and_then(JsonVal::as_arr) {
        for c in arr {
            chains.push(ChainDef {
                name: c.get("name").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                line: 0,
                end_line: 0,
                refs: json_str_vec(c.get("refs")),
                rel: c.get("rel").and_then(JsonVal::as_str).unwrap_or("see").to_string(),
                blame: json_blame(c.get("blame"), &default_by),
                source_file: None,
            });
        }
    }
    let mut rules = Vec::new();
    if let Some(arr) = val.get("rules").and_then(JsonVal::as_arr) {
        for r in arr {
            rules.push(RuleDef {
                name: r.get("name").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                line: 0,
                end_line: 0,
                where_expr: r.get("whereExpr").and_then(JsonVal::as_str).unwrap_or("").to_string(),
                style: json_opt_nonempty(r.get("style")),
                tags: json_str_vec(r.get("tags")),
                apply_tags: json_str_vec(r.get("applyTags")),
                blame: json_blame(r.get("blame"), &default_by),
                source_file: None,
            });
        }
    }
    let doc = ParsedDocument {
        header,
        artifacts,
        chains,
        rules,
        diagnostics: Vec::new(),
    };
    write_output(&serialize_document(&doc))
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_order_document(ptr: *const u8, len: usize) -> *mut u8 {
    let raw = read_input(ptr, len);
    let Ok(val) = parse_json(raw) else {
        return write_output("");
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let mode_str = val.get("mode").and_then(JsonVal::as_str).unwrap_or("canonical");
    let mode = OrderMode::parse(mode_str).unwrap_or(OrderMode::Canonical);
    let history = parse_commit_history(val.get("commitHistory"));
    let ordered = order_document_with_history(src, mode, &history);
    write_output(&ordered)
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
    let fmt = detect_import_format(content, filename);
    write_output(&fmt)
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
    let md = export_to_markdown(src, &opts);
    write_output(&md)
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
    push_usize(&mut json, res.book_count);
    json.push_str(",\"chainCount\":");
    push_usize(&mut json, res.chain_count);
    json.push_str(",\"artifactCount\":");
    push_usize(&mut json, res.artifact_count);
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
    let html = export_to_html(src, include_rules);
    write_output(&html)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_csv(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    let csv = export_to_csv(src);
    write_output(&csv)
}

#[unsafe(no_mangle)]
pub extern "C" fn wasm_export_json(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    let json = export_to_json(src);
    write_output(&json)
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
                push_usize(&mut json, v as usize);
            }
            json.push(']');
        }
    }
    json.push('}');
    write_output(&json)
}
