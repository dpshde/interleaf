//! Transport-agnostic JSON bridge helpers for `interleaf-import` shared by `interleaf-wasm`
//! and `interleaf-ffi`.

use crate::container::{
    decode_base64, embed_leaf_in_container, encode_base64, extract_leaf_from_container,
};
use crate::{
    detect_import_format, export_to_html, export_to_markdown, export_to_obsidian_vault,
    import_to_leaf, map_color_to_style, normalize_date, normalize_external_ref,
    parse_reference_verses_option, ExportMarkdownOptions, ImportOptions,
};
use interleaf_core::json::{
    parse_json, push_json_escaped, push_json_opt_str, push_json_str_array, push_json_usize, JsonVal,
};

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

pub fn detect_import_format_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return "markdown".to_string();
    };
    let content = val.get("content").and_then(JsonVal::as_str).unwrap_or("");
    let filename = val.get("filename").and_then(JsonVal::as_str);
    detect_import_format(content, filename)
}

pub fn map_color_to_style_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return "gold".to_string();
    };
    let color = val.get("raw").and_then(JsonVal::as_str);
    let fallback = val.get("fallback").and_then(JsonVal::as_str).unwrap_or("gold");
    map_color_to_style(color, fallback)
}

pub fn normalize_date_str(raw: &str) -> String {
    normalize_date(if raw.is_empty() { None } else { Some(raw) }).unwrap_or_default()
}

pub fn normalize_external_ref_json(raw: &str) -> String {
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
            out
        }
        None => "null".to_string(),
    }
}

pub fn import_to_leaf_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"format":"leaf","source":"","importedMarks":0,"importedNotes":0,"importedXrefs":0,"importedReads":0,"skipped":0,"warnings":["Invalid input JSON"]}"#
            .to_string();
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
    json
}

pub fn export_markdown_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return String::new();
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let opts = parse_export_md_opts(val.get("options"), false);
    export_to_markdown(src, &opts)
}

pub fn export_obsidian_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"files":[],"bookCount":0,"chainCount":0,"artifactCount":0}"#.to_string();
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
    json
}

pub fn export_html_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return String::new();
    };
    let src = val.get("source").and_then(JsonVal::as_str).unwrap_or("");
    let include_rules = val
        .get("options")
        .and_then(|o| o.get("includeRules"))
        .and_then(JsonVal::as_bool)
        .unwrap_or(true);
    export_to_html(src, include_rules)
}

/// Extracts an embedded UTF-8 `.leaf` document from a PNG (`iTXt`) or PDF (`/EmbeddedFiles`)
/// container passed as `{"bytesBase64":"..."}`.
pub fn extract_leaf_container_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"ok":false,"format":null,"leaf":null,"filename":null,"error":"Invalid input JSON"}"#
            .to_string();
    };
    let b64 = val
        .get("bytesBase64")
        .and_then(JsonVal::as_str)
        .unwrap_or("");
    let bytes = match decode_base64(b64) {
        Ok(b) => b,
        Err(e) => {
            let mut out = String::with_capacity(e.len() + 64);
            out.push_str(r#"{"ok":false,"format":null,"leaf":null,"filename":null,"error":"#);
            push_json_escaped(&mut out, &e);
            out.push('}');
            return out;
        }
    };
    let res = extract_leaf_from_container(&bytes);
    let mut out = String::with_capacity(res.leaf.as_ref().map_or(0, String::len) + 96);
    out.push_str(r#"{"ok":true,"format":"#);
    push_json_opt_str(&mut out, res.format.map(|f| f.as_str()));
    out.push_str(r#","leaf":"#);
    push_json_opt_str(&mut out, res.leaf.as_deref());
    out.push_str(r#","filename":"#);
    push_json_opt_str(&mut out, res.filename.as_deref());
    out.push_str(r#","error":null}"#);
    out
}

/// Embeds a UTF-8 `.leaf` document into a PNG (`iTXt`) or PDF (`/EmbeddedFiles` incremental update)
/// container passed as `{"bytesBase64":"...","leaf":"...","filename":"study.leaf"}`.
pub fn embed_leaf_container_json(raw: &str) -> String {
    let Ok(val) = parse_json(raw) else {
        return r#"{"ok":false,"format":null,"bytesBase64":null,"error":"Invalid input JSON"}"#
            .to_string();
    };
    let b64 = val
        .get("bytesBase64")
        .and_then(JsonVal::as_str)
        .unwrap_or("");
    let leaf = val.get("leaf").and_then(JsonVal::as_str).unwrap_or("");
    let filename = val.get("filename").and_then(JsonVal::as_str);
    let bytes = match decode_base64(b64) {
        Ok(b) => b,
        Err(e) => {
            let mut out = String::with_capacity(e.len() + 64);
            out.push_str(r#"{"ok":false,"format":null,"bytesBase64":null,"error":"#);
            push_json_escaped(&mut out, &e);
            out.push('}');
            return out;
        }
    };
    match embed_leaf_in_container(&bytes, leaf, filename) {
        Ok((format, stamped)) => {
            let encoded = encode_base64(&stamped);
            let mut out = String::with_capacity(encoded.len() + 64);
            out.push_str(r#"{"ok":true,"format":"#);
            push_json_escaped(&mut out, format.as_str());
            out.push_str(r#","bytesBase64":"#);
            push_json_escaped(&mut out, &encoded);
            out.push_str(r#","error":null}"#);
            out
        }
        Err(e) => {
            let mut out = String::with_capacity(e.len() + 64);
            out.push_str(r#"{"ok":false,"format":null,"bytesBase64":null,"error":"#);
            push_json_escaped(&mut out, &e);
            out.push('}');
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn import_bridge_json_roundtrips() {
        assert_eq!(detect_import_format_json("bad"), "markdown");
        assert_eq!(map_color_to_style_json(r##"{"raw":"#FFD700"}"##), "gold");
        assert_eq!(normalize_date_str("Dec 15, 2026"), "2026-12-15");
        assert_eq!(normalize_external_ref_json("Rom 8:1 (ESV)"), r#"{"ref":"ROM.8.1","tr":"ESV"}"#);
        assert!(import_to_leaf_json("bad").contains("Invalid input JSON"));
        assert!(export_obsidian_json("bad").contains("\"files\":[]"));
    }
}
