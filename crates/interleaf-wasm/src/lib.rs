use interleaf_core::json::{parse_json, JsonVal};
use interleaf_core::{
    combine_documents_to_source, format_document, order_document, CombineOptions, LeafSourceFile,
    OrderMode,
};
use interleaf_import::{
    detect_import_format, import_to_leaf, map_color_to_style, normalize_date,
    normalize_external_ref, ImportOptions,
};
use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::cell::Cell;

thread_local! {
    static LAST_LEN: Cell<usize> = const { Cell::new(0) };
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

#[unsafe(no_mangle)]
pub extern "C" fn wasm_format_document(ptr: *const u8, len: usize) -> *mut u8 {
    let src = read_input(ptr, len);
    let formatted = format_document(src);
    write_output(&formatted)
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
    let ordered = order_document(src, mode);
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
