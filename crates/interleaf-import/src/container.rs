//! Single-source zero-dependency container codec for embedding and extracting plain UTF-8
//! `.leaf` study documents inside binary archival containers:
//!
//! - **PNG (`iTXt`, ISO/IEC 15948):** Uncompressed UTF-8 `iTXt` chunk with keyword `"interleaf"`
//!   inserted immediately before `IEND` (idempotent replacement, IEEE 802.3 CRC-32). Readable even
//!   without Interleaf software via any PNG metadata tool or `strings`.
//! - **PDF (ISO 32000-1 / PDF/A-3 `/EmbeddedFiles` + `/AF`):** Appends an uncompressed UTF-8
//!   `/EmbeddedFile` stream (`study.leaf`) + `/Filespec` via a spec-compliant incremental update
//!   (supporting both classic `xref` trailers and PDF 1.5+ `/Type /XRef` streams without re-encoding
//!   existing pages or fonts). Also extracts uncompressed `.leaf` attachments added by external PDF
//!   tools (Adobe Acrobat, `pdfattach`, `qpdf`).
//!
//! By inverting the attachment direction (`.leaf` inside PNG/PDF rather than PNG/PDF inside `.leaf`),
//! `study.leaf` stays 100% pure UTF-8 text with zero brittle sidecar paths while every exported card,
//! scan PNG, or study PDF becomes a self-contained seed that cannot separate from its `.leaf` notes.

const PNG_SIG: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
const PNG_ITXT: [u8; 4] = *b"iTXt";
const PNG_IEND: [u8; 4] = *b"IEND";
const PNG_KEYWORD: &[u8] = b"interleaf";
const ZIP_LOCAL_SIG: [u8; 4] = [0x50, 0x4B, 0x03, 0x04];
const ZIP_CD_SIG: [u8; 4] = [0x50, 0x4B, 0x01, 0x02];
const ZIP_EOCD_SIG: [u8; 4] = [0x50, 0x4B, 0x05, 0x06];

const MAX_CONTAINER_BYTES: usize = 64 * 1024 * 1024; // 64 MiB defensive bound
const MAX_EPUB_ENTRIES: usize = 2_048;
const MAX_EPUB_ENTRY_BYTES: usize = 8 * 1024 * 1024;
const MAX_EPUB_TOTAL_TEXT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContainerFormat {
    Png,
    Pdf,
    Epub,
}

impl ContainerFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            ContainerFormat::Png => "png",
            ContainerFormat::Pdf => "pdf",
            ContainerFormat::Epub => "epub",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContainerExtractResult {
    pub format: Option<ContainerFormat>,
    pub leaf: Option<String>,
    pub filename: Option<String>,
}

// ============================================================================
// Zero-dependency IEEE 802.3 CRC-32 & RFC 4648 Base64
// ============================================================================

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut n = 0usize;
    while n < 256 {
        let mut c = n as u32;
        let mut k = 0;
        while k < 8 {
            c = if (c & 1) != 0 {
                0xEDB8_8320 ^ (c >> 1)
            } else {
                c >> 1
            };
            k += 1;
        }
        table[n] = c;
        n += 1;
    }
    table
};

pub fn crc32(bytes: &[u8]) -> u32 {
    let mut c = 0xFFFF_FFFFu32;
    for &b in bytes {
        c = CRC32_TABLE[((c ^ u32::from(b)) & 0xFF) as usize] ^ (c >> 8);
    }
    c ^ 0xFFFF_FFFF
}

const B64_ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn encode_base64(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let mut i = 0usize;
    while i + 3 <= input.len() {
        let n = (u32::from(input[i]) << 16)
            | (u32::from(input[i + 1]) << 8)
            | u32::from(input[i + 2]);
        out.push(B64_ALPHA[((n >> 18) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[((n >> 12) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[((n >> 6) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[(n & 0x3F) as usize] as char);
        i += 3;
    }
    let rem = input.len() - i;
    if rem == 1 {
        let n = u32::from(input[i]) << 16;
        out.push(B64_ALPHA[((n >> 18) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[((n >> 12) & 0x3F) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = (u32::from(input[i]) << 16) | (u32::from(input[i + 1]) << 8);
        out.push(B64_ALPHA[((n >> 18) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[((n >> 12) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[((n >> 6) & 0x3F) as usize] as char);
        out.push('=');
    }
    out
}

#[inline]
fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() / 4) * 3);
    let mut buf = [0u8; 4];
    let mut count = 0usize;
    let mut seen_pad = false;

    for &b in input.as_bytes() {
        if matches!(b, b' ' | b'\n' | b'\r' | b'\t') {
            continue;
        }
        if b == b'=' {
            seen_pad = true;
            continue;
        }
        if seen_pad {
            return Err("Invalid base64 data after '=' padding".to_string());
        }
        let Some(v) = b64_val(b) else {
            return Err(format!("Invalid base64 byte 0x{b:02x}"));
        };
        buf[count] = v;
        count += 1;
        if count == 4 {
            out.push((buf[0] << 2) | (buf[1] >> 4));
            out.push((buf[1] << 4) | (buf[2] >> 2));
            out.push((buf[2] << 6) | buf[3]);
            count = 0;
        }
    }

    match count {
        0 => Ok(out),
        1 => Err("Invalid base64 length".to_string()),
        2 => {
            out.push((buf[0] << 2) | (buf[1] >> 4));
            Ok(out)
        }
        3 => {
            out.push((buf[0] << 2) | (buf[1] >> 4));
            out.push((buf[1] << 4) | (buf[2] >> 2));
            Ok(out)
        }
        _ => unreachable!(),
    }
}

// ============================================================================
// Container detection & unified entry points
// ============================================================================

pub fn is_png(bytes: &[u8]) -> bool {
    bytes.len() >= 24 && bytes[..8] == PNG_SIG
}

pub fn is_pdf(bytes: &[u8]) -> bool {
    find_subslice(&bytes[..bytes.len().min(1024)], b"%PDF-").is_some()
}

pub fn is_epub(bytes: &[u8]) -> bool {
    if bytes.len() < 30 || bytes[..4] != ZIP_LOCAL_SIG {
        return false;
    }
    if find_subslice(&bytes[..bytes.len().min(128)], b"application/epub+zip").is_some() {
        return true;
    }
    ZipArchive::parse(bytes)
        .is_ok_and(|z| z.find_entry_ci("META-INF/container.xml").is_some())
}

pub fn detect_container_format(bytes: &[u8]) -> Option<ContainerFormat> {
    if is_png(bytes) {
        Some(ContainerFormat::Png)
    } else if is_pdf(bytes) {
        Some(ContainerFormat::Pdf)
    } else if is_epub(bytes) {
        Some(ContainerFormat::Epub)
    } else {
        None
    }
}

pub fn extract_leaf_from_container(bytes: &[u8]) -> ContainerExtractResult {
    let Some(format) = detect_container_format(bytes) else {
        return ContainerExtractResult {
            format: None,
            leaf: None,
            filename: None,
        };
    };
    match format {
        ContainerFormat::Png => ContainerExtractResult {
            format: Some(ContainerFormat::Png),
            leaf: extract_leaf_from_png(bytes),
            filename: None,
        },
        ContainerFormat::Pdf => {
            let (leaf, filename) = extract_leaf_from_pdf_with_name(bytes)
                .map(|(l, n)| (Some(l), n))
                .unwrap_or((None, None));
            ContainerExtractResult {
                format: Some(ContainerFormat::Pdf),
                leaf,
                filename,
            }
        }
        ContainerFormat::Epub => {
            let (leaf, filename) = extract_leaf_from_epub_with_name(bytes)
                .map(|(l, n)| (Some(l), n))
                .unwrap_or((None, None));
            ContainerExtractResult {
                format: Some(ContainerFormat::Epub),
                leaf,
                filename,
            }
        }
    }
}

pub fn embed_leaf_in_container(
    bytes: &[u8],
    leaf: &str,
    embedded_name: Option<&str>,
) -> Result<(ContainerFormat, Vec<u8>), String> {
    if bytes.len() > MAX_CONTAINER_BYTES {
        return Err("Container exceeds 64 MiB limit".to_string());
    }
    let Some(format) = detect_container_format(bytes) else {
        return Err("Unsupported container format (expected PNG or PDF)".to_string());
    };
    let out = match format {
        ContainerFormat::Png => embed_leaf_in_png(bytes, leaf)?,
        ContainerFormat::Pdf => {
            let fname = embedded_name.unwrap_or("study.leaf");
            embed_leaf_in_pdf(bytes, leaf, fname)?
        }
        ContainerFormat::Epub => {
            return Err("Embedding .leaf inside EPUB containers is not supported (expected PNG or PDF)".to_string());
        }
    };
    Ok((format, out))
}

// ============================================================================
// PNG (`iTXt`, ISO/IEC 15948)
// ============================================================================

fn read_u32_be(bytes: &[u8], offset: usize) -> Option<u32> {
    let slice = bytes.get(offset..offset.checked_add(4)?)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn is_interleaf_itxt_data(data: &[u8]) -> bool {
    data.len() >= PNG_KEYWORD.len() + 5
        && data.starts_with(PNG_KEYWORD)
        && data[PNG_KEYWORD.len()] == 0
}

fn build_png_itxt_chunk(leaf: &str) -> Vec<u8> {
    let text_bytes = leaf.as_bytes();
    // keyword + NUL + compressionFlag(0) + compressionMethod(0) + lang("") + NUL + transKw("") + NUL + text
    let data_len = PNG_KEYWORD.len() + 5 + text_bytes.len();
    let mut chunk = Vec::with_capacity(12 + data_len);
    chunk.extend_from_slice(&(data_len as u32).to_be_bytes());
    chunk.extend_from_slice(&PNG_ITXT);
    chunk.extend_from_slice(PNG_KEYWORD);
    chunk.extend_from_slice(&[0u8, 0, 0, 0, 0]);
    chunk.extend_from_slice(text_bytes);
    let checksum = crc32(&chunk[4..8 + data_len]);
    chunk.extend_from_slice(&checksum.to_be_bytes());
    chunk
}

/// Inserts an uncompressed UTF-8 PNG `iTXt` chunk (`keyword = "interleaf"`) right before `IEND`.
/// Idempotent: replaces any existing `"interleaf"` `iTXt` chunk cleanly.
pub fn embed_leaf_in_png(png: &[u8], leaf: &str) -> Result<Vec<u8>, String> {
    if leaf.trim().is_empty() {
        return Err("Cannot embed empty .leaf text".to_string());
    }
    if !is_png(png) {
        return Err("Invalid PNG signature".to_string());
    }
    let new_chunk = build_png_itxt_chunk(leaf);
    let mut out = Vec::with_capacity(png.len() + new_chunk.len());
    out.extend_from_slice(&PNG_SIG);

    let mut offset = 8usize;
    let mut inserted = false;
    while offset.checked_add(12).is_some_and(|end| end <= png.len()) {
        let len = read_u32_be(png, offset).ok_or_else(|| "Truncated PNG chunk".to_string())? as usize;
        let total = len
            .checked_add(12)
            .ok_or_else(|| "PNG chunk length overflow".to_string())?;
        let next = offset
            .checked_add(total)
            .ok_or_else(|| "PNG chunk offset overflow".to_string())?;
        if next > png.len() {
            return Err("Truncated PNG chunk payload".to_string());
        }
        let ctype = &png[offset + 4..offset + 8];
        let payload = &png[offset + 8..offset + 8 + len];

        if ctype == PNG_ITXT && is_interleaf_itxt_data(payload) {
            offset = next;
            continue;
        }
        if ctype == PNG_IEND && !inserted {
            out.extend_from_slice(&new_chunk);
            inserted = true;
        }
        out.extend_from_slice(&png[offset..next]);
        offset = next;
        if ctype == PNG_IEND {
            break;
        }
    }

    if !inserted {
        return Err("PNG is missing IEND terminator chunk".to_string());
    }
    Ok(out)
}

/// Extracts an embedded UTF-8 `.leaf` document from a PNG `iTXt` chunk (`keyword = "interleaf"`).
pub fn extract_leaf_from_png(png: &[u8]) -> Option<String> {
    if !is_png(png) {
        return None;
    }
    let mut offset = 8usize;
    while offset.checked_add(12).is_some_and(|end| end <= png.len()) {
        let len = read_u32_be(png, offset)? as usize;
        let next = offset.checked_add(len.checked_add(12)?)?;
        if next > png.len() {
            return None;
        }
        let ctype = &png[offset + 4..offset + 8];
        if ctype == PNG_ITXT {
            let data = &png[offset + 8..offset + 8 + len];
            if is_interleaf_itxt_data(data) {
                let comp_flag = data[PNG_KEYWORD.len() + 1];
                if comp_flag != 0 {
                    return None;
                }
                let mut p = PNG_KEYWORD.len() + 3;
                while p < data.len() && data[p] != 0 {
                    p += 1;
                }
                if p >= data.len() {
                    return None;
                }
                p += 1; // skip NUL after language tag
                while p < data.len() && data[p] != 0 {
                    p += 1;
                }
                if p >= data.len() {
                    return None;
                }
                p += 1; // skip NUL after translated keyword
                let text = String::from_utf8_lossy(&data[p..]).into_owned();
                if !text.trim().is_empty() {
                    return Some(text);
                }
            }
        }
        if ctype == PNG_IEND {
            break;
        }
        offset = next;
    }
    None
}

// ============================================================================
// PDF (ISO 32000-1 / PDF/A-3 `/EmbeddedFiles` + `/AF` via Incremental Update)
// ============================================================================

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn rfind_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).rposition(|w| w == needle)
}

#[inline]
fn is_pdf_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n' | 0x00 | 0x0C)
}

#[inline]
fn is_pdf_delim(b: u8) -> bool {
    matches!(
        b,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

fn skip_pdf_ws_and_comments(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() {
        if is_pdf_ws(bytes[i]) {
            i += 1;
        } else if bytes[i] == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
        } else {
            break;
        }
    }
    i
}

fn parse_uint_at(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
    let mut i = start;
    if i >= bytes.len() || !bytes[i].is_ascii_digit() {
        return None;
    }
    let mut val = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        val = val
            .checked_mul(10)?
            .checked_add(usize::from(bytes[i] - b'0'))?;
        i += 1;
    }
    Some((val, i))
}

/// Given `bytes[start..]` starting with `<<`, returns the byte range `(start, end_exclusive)`
/// of the balanced PDF dictionary (respecting nested `<<...>>`, `(...)` strings, `<...>` hex,
/// and `%` comments).
fn scan_balanced_pdf_dict(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
    if bytes.get(start..start.checked_add(2)?) != Some(b"<<") {
        return None;
    }
    let mut i = start;
    let mut depth = 0usize;
    let mut paren_depth = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if paren_depth > 0 {
            if b == b'\\' {
                i = i.saturating_add(2);
                continue;
            } else if b == b'(' {
                paren_depth += 1;
            } else if b == b')' {
                paren_depth -= 1;
            }
            i += 1;
            continue;
        }
        if b == b'%' {
            while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
                i += 1;
            }
            continue;
        }
        if b == b'(' {
            paren_depth = 1;
            i += 1;
            continue;
        }
        if b == b'<' && bytes.get(i + 1) == Some(&b'<') {
            depth += 1;
            i += 2;
            continue;
        }
        if b == b'>' && bytes.get(i + 1) == Some(&b'>') {
            depth = depth.saturating_sub(1);
            i += 2;
            if depth == 0 {
                return Some((start, i));
            }
            continue;
        }
        i += 1;
    }
    None
}

/// Scans a single PDF value starting at `start` (after whitespace), returning `(start, end_exclusive)`.
/// Handles indirect refs (`N G R`), dictionaries (`<<...>>`), arrays (`[...]`), literal strings
/// (`(...)`), hex strings (`<...>`), names (`/Foo`), booleans, `null`, and numbers.
fn scan_pdf_value(bytes: &[u8], start: usize) -> Option<(usize, usize)> {
    let i = skip_pdf_ws_and_comments(bytes, start);
    if i >= bytes.len() {
        return None;
    }
    match bytes[i] {
        b'<' if bytes.get(i + 1) == Some(&b'<') => scan_balanced_pdf_dict(bytes, i),
        b'<' => {
            let mut j = i + 1;
            while j < bytes.len() && bytes[j] != b'>' {
                j += 1;
            }
            if j < bytes.len() {
                Some((i, j + 1))
            } else {
                None
            }
        }
        b'(' => {
            let mut j = i + 1;
            let mut depth = 1usize;
            while j < bytes.len() && depth > 0 {
                if bytes[j] == b'\\' {
                    j = j.saturating_add(2);
                    continue;
                }
                if bytes[j] == b'(' {
                    depth += 1;
                } else if bytes[j] == b')' {
                    depth -= 1;
                }
                j += 1;
            }
            if depth == 0 {
                Some((i, j))
            } else {
                None
            }
        }
        b'[' => {
            let mut j = i + 1;
            let mut depth = 1usize;
            let mut paren = 0usize;
            while j < bytes.len() && depth > 0 {
                let b = bytes[j];
                if paren > 0 {
                    if b == b'\\' {
                        j = j.saturating_add(2);
                        continue;
                    }
                    if b == b'(' {
                        paren += 1;
                    } else if b == b')' {
                        paren -= 1;
                    }
                    j += 1;
                    continue;
                }
                if b == b'%' {
                    while j < bytes.len() && bytes[j] != b'\n' && bytes[j] != b'\r' {
                        j += 1;
                    }
                    continue;
                }
                if b == b'(' {
                    paren = 1;
                } else if b == b'[' {
                    depth += 1;
                } else if b == b']' {
                    depth -= 1;
                }
                j += 1;
            }
            if depth == 0 {
                Some((i, j))
            } else {
                None
            }
        }
        b'/' => {
            let mut j = i + 1;
            while j < bytes.len() && !is_pdf_ws(bytes[j]) && !is_pdf_delim(bytes[j]) {
                j += 1;
            }
            Some((i, j))
        }
        _ => {
            // Check for indirect reference `<obj> <gen> R`
            if let Some((_, end1)) = parse_uint_at(bytes, i) {
                let ws1 = skip_pdf_ws_and_comments(bytes, end1);
                if ws1 > end1 {
                    if let Some((_, end2)) = parse_uint_at(bytes, ws1) {
                        let ws2 = skip_pdf_ws_and_comments(bytes, end2);
                        if ws2 > end2
                            && bytes.get(ws2) == Some(&b'R')
                            && bytes
                                .get(ws2 + 1)
                                .is_none_or(|&c| is_pdf_ws(c) || is_pdf_delim(c))
                        {
                            return Some((i, ws2 + 1));
                        }
                    }
                }
            }
            let mut j = i;
            while j < bytes.len() && !is_pdf_ws(bytes[j]) && !is_pdf_delim(bytes[j]) {
                j += 1;
            }
            if j > i {
                Some((i, j))
            } else {
                None
            }
        }
    }
}

/// Parses top-level `(key_name_without_slash, raw_value_slice)` entries from a `<< ... >>` dict.
fn parse_pdf_dict_entries(dict: &[u8]) -> Vec<(&[u8], &[u8])> {
    let mut entries = Vec::new();
    if dict.len() < 4 || &dict[..2] != b"<<" || &dict[dict.len() - 2..] != b">>" {
        return entries;
    }
    let inner = &dict[2..dict.len() - 2];
    let mut i = 0usize;
    while i < inner.len() {
        i = skip_pdf_ws_and_comments(inner, i);
        if i >= inner.len() {
            break;
        }
        if inner[i] != b'/' {
            break;
        }
        let key_start = i + 1;
        let mut key_end = key_start;
        while key_end < inner.len() && !is_pdf_ws(inner[key_end]) && !is_pdf_delim(inner[key_end]) {
            key_end += 1;
        }
        let key = &inner[key_start..key_end];
        let Some((v_start, v_end)) = scan_pdf_value(inner, key_end) else {
            break;
        };
        entries.push((key, &inner[v_start..v_end]));
        i = v_end;
    }
    entries
}

fn dict_get<'a>(entries: &[(&'a [u8], &'a [u8])], key: &[u8]) -> Option<&'a [u8]> {
    entries.iter().rev().find(|(k, _)| *k == key).map(|(_, v)| *v)
}

fn parse_indirect_ref(val: &[u8]) -> Option<(usize, usize)> {
    let i = skip_pdf_ws_and_comments(val, 0);
    let (obj_id, end1) = parse_uint_at(val, i)?;
    let ws1 = skip_pdf_ws_and_comments(val, end1);
    if ws1 == end1 {
        return None;
    }
    let (gen_num, end2) = parse_uint_at(val, ws1)?;
    let ws2 = skip_pdf_ws_and_comments(val, end2);
    if ws2 > end2 && val.get(ws2) == Some(&b'R') {
        Some((obj_id, gen_num))
    } else {
        None
    }
}

fn parse_pdf_literal_string(val: &[u8]) -> Option<String> {
    let i = skip_pdf_ws_and_comments(val, 0);
    if val.get(i) != Some(&b'(') {
        return None;
    }
    let mut out = Vec::new();
    let mut j = i + 1;
    let mut depth = 1usize;
    while j < val.len() && depth > 0 {
        let b = val[j];
        if b == b'\\' {
            j += 1;
            if j >= val.len() {
                break;
            }
            match val[j] {
                b'n' => out.push(b'\n'),
                b'r' => out.push(b'\r'),
                b't' => out.push(b'\t'),
                b'(' => out.push(b'('),
                b')' => out.push(b')'),
                b'\\' => out.push(b'\\'),
                other => out.push(other),
            }
            j += 1;
            continue;
        }
        if b == b'(' {
            depth += 1;
            out.push(b);
        } else if b == b')' {
            depth -= 1;
            if depth > 0 {
                out.push(b);
            }
        } else {
            out.push(b);
        }
        j += 1;
    }
    if depth != 0 {
        return None;
    }
    // Decode UTF-16BE BOM strings (common in PDF `/UF` entries) as well as UTF-8/ASCII
    if out.len() >= 2 && out[0] == 0xFE && out[1] == 0xFF {
        let units: Vec<u16> = out[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return Some(String::from_utf16_lossy(&units));
    }
    Some(String::from_utf8_lossy(&out).into_owned())
}

fn sanitize_pdf_leaf_filename(raw: &str) -> String {
    let stem = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("study.leaf")
        .trim();
    let mut clean = String::with_capacity(stem.len() + 5);
    for ch in stem.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
            clean.push(ch);
        } else if ch == ' ' {
            clean.push('-');
        }
    }
    let clean = clean.trim_matches('.').to_string();
    if clean.is_empty() {
        return "study.leaf".to_string();
    }
    if clean.to_ascii_lowercase().ends_with(".leaf") {
        clean
    } else {
        format!("{clean}.leaf")
    }
}

/// Locates the latest top-level `<obj_id> <gen> obj` definition in `pdf` and returns the slice
/// of its object body (starting right after `obj`).
fn find_latest_pdf_obj_body<'a>(pdf: &'a [u8], obj_id: usize, gen_num: usize) -> Option<&'a [u8]> {
    let needle = format!("{obj_id} {gen_num} obj").into_bytes();
    let mut search_end = pdf.len();
    while let Some(pos) = rfind_subslice(&pdf[..search_end], &needle) {
        let before_ok = pos == 0 || is_pdf_ws(pdf[pos - 1]);
        let after = pos + needle.len();
        let after_ok = after < pdf.len() && (is_pdf_ws(pdf[after]) || is_pdf_delim(pdf[after]));
        if before_ok && after_ok {
            return Some(&pdf[after..]);
        }
        search_end = pos;
    }
    None
}

fn find_last_startxref(pdf: &[u8]) -> Option<usize> {
    let tail_start = pdf.len().saturating_sub(4096);
    let rel = rfind_subslice(&pdf[tail_start..], b"startxref")?;
    let mut i = tail_start + rel + b"startxref".len();
    i = skip_pdf_ws_and_comments(pdf, i);
    let (offset, _) = parse_uint_at(pdf, i)?;
    if offset < pdf.len() {
        Some(offset)
    } else {
        None
    }
}

struct PdfTrailerInfo<'a> {
    prev_xref_offset: usize,
    prev_is_xref_stream: bool,
    size: usize,
    root_id: usize,
    root_gen: usize,
    info_raw: Option<&'a [u8]>,
    id_raw: Option<&'a [u8]>,
}

fn inspect_pdf_trailer<'a>(pdf: &'a [u8]) -> Result<PdfTrailerInfo<'a>, String> {
    let prev_xref_offset = find_last_startxref(pdf)
        .ok_or_else(|| "PDF is missing a valid startxref table offset".to_string())?;
    let at = skip_pdf_ws_and_comments(pdf, prev_xref_offset);
    let (prev_is_xref_stream, dict_slice) = if pdf[at..].starts_with(b"xref") {
        let trailer_rel = find_subslice(&pdf[at..], b"trailer")
            .ok_or_else(|| "PDF classic xref is missing trailer dictionary".to_string())?;
        let d_start = skip_pdf_ws_and_comments(pdf, at + trailer_rel + b"trailer".len());
        let (ds, de) = scan_balanced_pdf_dict(pdf, d_start)
            .ok_or_else(|| "PDF trailer dictionary is malformed".to_string())?;
        (false, &pdf[ds..de])
    } else {
        // Expect PDF 1.5+ cross-reference stream `<n> <g> obj << /Type /XRef ... >>`
        let (_, end1) = parse_uint_at(pdf, at)
            .ok_or_else(|| "PDF startxref does not point to xref table or XRef stream".to_string())?;
        let ws1 = skip_pdf_ws_and_comments(pdf, end1);
        let (_, end2) = parse_uint_at(pdf, ws1)
            .ok_or_else(|| "Malformed XRef stream object header".to_string())?;
        let ws2 = skip_pdf_ws_and_comments(pdf, end2);
        if !pdf[ws2..].starts_with(b"obj") {
            return Err("PDF startxref object header missing 'obj'".to_string());
        }
        let d_start = skip_pdf_ws_and_comments(pdf, ws2 + 3);
        let (ds, de) = scan_balanced_pdf_dict(pdf, d_start)
            .ok_or_else(|| "PDF XRef stream dictionary is malformed".to_string())?;
        (true, &pdf[ds..de])
    };

    let entries = parse_pdf_dict_entries(dict_slice);
    if dict_get(&entries, b"Encrypt").is_some() {
        return Err("Cannot embed .leaf into an encrypted PDF".to_string());
    }
    let size_raw = dict_get(&entries, b"Size")
        .ok_or_else(|| "PDF trailer is missing /Size".to_string())?;
    let (size, _) = parse_uint_at(size_raw, skip_pdf_ws_and_comments(size_raw, 0))
        .ok_or_else(|| "PDF trailer /Size is invalid".to_string())?;
    let root_raw = dict_get(&entries, b"Root")
        .ok_or_else(|| "PDF trailer is missing /Root".to_string())?;
    let (root_id, root_gen) = parse_indirect_ref(root_raw)
        .ok_or_else(|| "PDF trailer /Root is not an indirect reference".to_string())?;
    let info_raw = dict_get(&entries, b"Info");
    let id_raw = dict_get(&entries, b"ID");

    Ok(PdfTrailerInfo {
        prev_xref_offset,
        prev_is_xref_stream,
        size,
        root_id,
        root_gen,
        info_raw,
        id_raw,
    })
}

/// Builds an updated `/Root` Catalog dictionary when `/Root` is a top-level indirect object,
/// preserving every existing Catalog key while wiring `/Names /EmbeddedFiles` and PDF/A-3 `/AF`.
fn build_updated_catalog_dict(
    pdf: &[u8],
    root_id: usize,
    root_gen: usize,
    fname: &str,
    fs_id: usize,
) -> Option<Vec<u8>> {
    let body = find_latest_pdf_obj_body(pdf, root_id, root_gen)?;
    let d_start = skip_pdf_ws_and_comments(body, 0);
    let (ds, de) = scan_balanced_pdf_dict(body, d_start)?;
    let entries = parse_pdf_dict_entries(&body[ds..de]);
    if dict_get(&entries, b"Pages").is_none() && dict_get(&entries, b"Type") != Some(b"/Catalog") {
        return None;
    }

    let mut out = Vec::with_capacity((de - ds) + 256);
    out.extend_from_slice(b"<<");

    let mut existing_names_val: Option<&[u8]> = None;
    let mut existing_af_val: Option<&[u8]> = None;

    for &(k, v) in &entries {
        if k == b"Names" {
            existing_names_val = Some(v);
            continue;
        }
        if k == b"AF" {
            existing_af_val = Some(v);
            continue;
        }
        out.push(b' ');
        out.push(b'/');
        out.extend_from_slice(k);
        out.push(b' ');
        out.extend_from_slice(v);
    }

    // Merge /Names dictionary if inline or top-level indirect; otherwise preserve indirect ref
    let mut merged_names: Option<Vec<u8>> = None;
    if let Some(nv) = existing_names_val {
        let names_dict_slice = if nv.starts_with(b"<<") {
            Some(nv)
        } else if let Some((nid, ngen)) = parse_indirect_ref(nv) {
            find_latest_pdf_obj_body(pdf, nid, ngen).and_then(|nb| {
                let ns = skip_pdf_ws_and_comments(nb, 0);
                scan_balanced_pdf_dict(nb, ns).map(|(a, b)| &nb[a..b])
            })
        } else {
            None
        };
        if let Some(nd) = names_dict_slice {
            let n_entries = parse_pdf_dict_entries(nd);
            let mut n_out = Vec::with_capacity(nd.len() + 96);
            n_out.extend_from_slice(b"<<");
            for &(nk, nv2) in &n_entries {
                if nk == b"EmbeddedFiles" {
                    continue;
                }
                n_out.push(b' ');
                n_out.push(b'/');
                n_out.extend_from_slice(nk);
                n_out.push(b' ');
                n_out.extend_from_slice(nv2);
            }
            n_out.extend_from_slice(
                format!(" /EmbeddedFiles << /Names [({fname}) {fs_id} 0 R] >> >>").as_bytes(),
            );
            merged_names = Some(n_out);
        } else {
            // Unreachable compressed /Names object: preserve it untouched and attach via /AF
            out.extend_from_slice(b" /Names ");
            out.extend_from_slice(nv);
        }
    } else {
        merged_names = Some(
            format!("<< /EmbeddedFiles << /Names [({fname}) {fs_id} 0 R] >> >>").into_bytes(),
        );
    }
    if let Some(mn) = merged_names {
        out.extend_from_slice(b" /Names ");
        out.extend_from_slice(&mn);
    }

    // Wire PDF/A-3 Associated Files (`/AF`)
    if let Some(af) = existing_af_val {
        if af.starts_with(b"[") && af.ends_with(b"]") {
            out.extend_from_slice(b" /AF ");
            out.extend_from_slice(&af[..af.len() - 1]);
            out.extend_from_slice(format!(" {fs_id} 0 R]").as_bytes());
        } else {
            out.extend_from_slice(format!(" /AF [{fs_id} 0 R]").as_bytes());
        }
    } else {
        out.extend_from_slice(format!(" /AF [{fs_id} 0 R]").as_bytes());
    }

    out.extend_from_slice(b" >>");
    Some(out)
}

/// Appends an uncompressed UTF-8 `.leaf` file attachment to any unencrypted PDF via a
/// spec-compliant ISO 32000-1 incremental update (classic `xref` or PDF 1.5+ `/Type /XRef`).
/// Existing pages, fonts, and layout bytes remain untouched.
pub fn embed_leaf_in_pdf(pdf: &[u8], leaf: &str, filename: &str) -> Result<Vec<u8>, String> {
    if leaf.trim().is_empty() {
        return Err("Cannot embed empty .leaf text".to_string());
    }
    if !is_pdf(pdf) {
        return Err("Invalid PDF header (expected %PDF-)".to_string());
    }
    let info = inspect_pdf_trailer(pdf)?;
    let fname = sanitize_pdf_leaf_filename(filename);

    let ef_id = info.size;
    let fs_id = info
        .size
        .checked_add(1)
        .ok_or_else(|| "PDF object table size overflow".to_string())?;

    let updated_catalog =
        build_updated_catalog_dict(pdf, info.root_id, info.root_gen, &fname, fs_id);

    let mut out = Vec::with_capacity(pdf.len() + leaf.len() + 1024);
    out.extend_from_slice(pdf);
    if !out.ends_with(b"\n") {
        out.push(b'\n');
    }

    // 1. EmbeddedFile uncompressed UTF-8 stream object
    let ef_offset = out.len();
    let leaf_bytes = leaf.as_bytes();
    out.extend_from_slice(
        format!(
            "{ef_id} 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fplain /InterleafVersion 1 /Params << /Size {} >> /Length {} >>\nstream\n",
            leaf_bytes.len(),
            leaf_bytes.len()
        )
        .as_bytes(),
    );
    out.extend_from_slice(leaf_bytes);
    out.extend_from_slice(b"\nendstream\nendobj\n");

    // 2. Filespec object referencing the EmbeddedFile stream
    let fs_offset = out.len();
    out.extend_from_slice(
        format!(
            "{fs_id} 0 obj\n<< /Type /Filespec /F ({fname}) /UF ({fname}) /Desc (Interleaf Bible study source (.leaf)) /AFRelationship /Source /EF << /F {ef_id} 0 R /UF {ef_id} 0 R >> >>\nendobj\n"
        )
        .as_bytes(),
    );

    // 3. Updated Catalog object (when top-level)
    let root_offset = if let Some(cat_dict) = updated_catalog {
        let off = out.len();
        out.extend_from_slice(format!("{} {} obj\n", info.root_id, info.root_gen).as_bytes());
        out.extend_from_slice(&cat_dict);
        out.extend_from_slice(b"\nendobj\n");
        Some(off)
    } else {
        None
    };

    // 4. Incremental cross-reference section matching the prior trailer style
    if !info.prev_is_xref_stream {
        let new_size = fs_id + 1;
        let xref_offset = out.len();
        out.extend_from_slice(b"xref\n");
        if let Some(r_off) = root_offset {
            out.extend_from_slice(
                format!(
                    "{} 1\n{:010} {:05} n \n",
                    info.root_id, r_off, info.root_gen
                )
                .as_bytes(),
            );
        }
        out.extend_from_slice(
            format!("{ef_id} 2\n{ef_offset:010} 00000 n \n{fs_offset:010} 00000 n \n").as_bytes(),
        );
        out.extend_from_slice(
            format!(
                "trailer\n<< /Size {new_size} /Root {} {} R /Prev {}",
                info.root_id, info.root_gen, info.prev_xref_offset
            )
            .as_bytes(),
        );
        if let Some(inf) = info.info_raw {
            out.extend_from_slice(b" /Info ");
            out.extend_from_slice(inf);
        }
        if let Some(idv) = info.id_raw {
            out.extend_from_slice(b" /ID ");
            out.extend_from_slice(idv);
        }
        out.extend_from_slice(format!(" >>\nstartxref\n{xref_offset}\n%%EOF\n").as_bytes());
    } else {
        let xref_id = fs_id + 1;
        let new_size = xref_id + 1;
        let xref_offset = out.len();

        let mut entries: Vec<(usize, usize, usize)> = Vec::with_capacity(4);
        if let Some(r_off) = root_offset {
            entries.push((info.root_id, r_off, info.root_gen));
        }
        entries.push((ef_id, ef_offset, 0));
        entries.push((fs_id, fs_offset, 0));
        entries.push((xref_id, xref_offset, 0));
        interleaf_core::sort::sort_by_key(&mut entries[..], |e| e.0);

        // Group contiguous object IDs into /Index pairs and pack 7-byte entries (/W [1 4 2])
        let mut index_pairs: Vec<(usize, usize)> = Vec::new();
        let mut stream_bytes: Vec<u8> = Vec::with_capacity(entries.len() * 7);
        for &(id, off, gen_num) in &entries {
            if let Some(last) = index_pairs.last_mut() {
                if last.0 + last.1 == id {
                    last.1 += 1;
                } else {
                    index_pairs.push((id, 1));
                }
            } else {
                index_pairs.push((id, 1));
            }
            let off32 = u32::try_from(off).map_err(|_| "PDF offset exceeds 4 GiB".to_string())?;
            let gen16 = u16::try_from(gen_num).unwrap_or(0);
            stream_bytes.push(1u8); // type 1: uncompressed indirect object
            stream_bytes.extend_from_slice(&off32.to_be_bytes());
            stream_bytes.extend_from_slice(&gen16.to_be_bytes());
        }

        let mut index_str = String::new();
        for (idx, (start, count)) in index_pairs.iter().enumerate() {
            if idx > 0 {
                index_str.push(' ');
            }
            index_str.push_str(&format!("{start} {count}"));
        }

        out.extend_from_slice(
            format!(
                "{xref_id} 0 obj\n<< /Type /XRef /Size {new_size} /Root {} {} R /Prev {} /W [1 4 2] /Index [{index_str}] /Length {}",
                info.root_id,
                info.root_gen,
                info.prev_xref_offset,
                stream_bytes.len()
            )
            .as_bytes(),
        );
        if let Some(inf) = info.info_raw {
            out.extend_from_slice(b" /Info ");
            out.extend_from_slice(inf);
        }
        if let Some(idv) = info.id_raw {
            out.extend_from_slice(b" /ID ");
            out.extend_from_slice(idv);
        }
        out.extend_from_slice(b" >>\nstream\n");
        out.extend_from_slice(&stream_bytes);
        out.extend_from_slice(
            format!("\nendstream\nendobj\nstartxref\n{xref_offset}\n%%EOF\n").as_bytes(),
        );
    }

    Ok(out)
}

/// Extracts stream payload bytes from an uncompressed PDF stream object whose `<< ... >>` dict
/// ends at `dict_end` inside `pdf`.
fn extract_uncompressed_pdf_stream<'a>(
    pdf: &'a [u8],
    dict_slice: &[u8],
    dict_end: usize,
) -> Option<&'a [u8]> {
    let entries = parse_pdf_dict_entries(dict_slice);
    if dict_get(&entries, b"Filter").is_some() {
        return None;
    }
    let len_raw = dict_get(&entries, b"Length")?;
    let (stream_len, _) = parse_uint_at(len_raw, skip_pdf_ws_and_comments(len_raw, 0))?;
    let kw = skip_pdf_ws_and_comments(pdf, dict_end);
    if !pdf[kw..].starts_with(b"stream") {
        return None;
    }
    let after_kw = kw + b"stream".len();
    let data_start = if pdf[after_kw..].starts_with(b"\r\n") {
        after_kw + 2
    } else if pdf[after_kw..].starts_with(b"\n") {
        after_kw + 1
    } else {
        return None;
    };
    let data_end = data_start.checked_add(stream_len)?;
    if data_end > pdf.len() {
        return None;
    }
    let after_data = skip_pdf_ws_and_comments(pdf, data_end);
    if !pdf[after_data..].starts_with(b"endstream") {
        return None;
    }
    Some(&pdf[data_start..data_end])
}

/// Finds the latest `.leaf` `/Filespec` filename referencing `ef_obj_id` (or any `.leaf` filespec).
fn find_latest_leaf_filespec(pdf: &[u8]) -> Option<(Option<String>, (usize, usize))> {
    let mut search_end = pdf.len();
    while let Some(pos) = rfind_subslice(&pdf[..search_end], b"/Filespec") {
        // Walk back to the enclosing `<<`
        let lookback_start = pos.saturating_sub(256);
        if let Some(rel_open) = rfind_subslice(&pdf[lookback_start..pos], b"<<") {
            let d_start = lookback_start + rel_open;
            if let Some((ds, de)) = scan_balanced_pdf_dict(pdf, d_start) {
                let entries = parse_pdf_dict_entries(&pdf[ds..de]);
                if dict_get(&entries, b"Type") == Some(b"/Filespec") {
                    let name = dict_get(&entries, b"UF")
                        .and_then(parse_pdf_literal_string)
                        .or_else(|| dict_get(&entries, b"F").and_then(parse_pdf_literal_string));
                    let is_leaf_name = name
                        .as_deref()
                        .is_some_and(|n| n.trim().to_ascii_lowercase().ends_with(".leaf"));
                    if is_leaf_name {
                        if let Some(ef_val) = dict_get(&entries, b"EF") {
                            let ef_entries = parse_pdf_dict_entries(ef_val);
                            let stream_ref = dict_get(&ef_entries, b"UF")
                                .or_else(|| dict_get(&ef_entries, b"F"))
                                .and_then(parse_indirect_ref);
                            if let Some(r) = stream_ref {
                                return Some((name, r));
                            }
                        }
                    }
                }
            }
        }
        search_end = pos;
    }
    None
}

fn extract_leaf_from_pdf_with_name(pdf: &[u8]) -> Option<(String, Option<String>)> {
    if !is_pdf(pdf) {
        return None;
    }

    // Pass 1: Latest Interleaf-stamped uncompressed `/EmbeddedFile` stream (idempotent on re-stamp)
    let mut search_end = pdf.len();
    while let Some(pos) = rfind_subslice(&pdf[..search_end], b"/InterleafVersion") {
        let lookback_start = pos.saturating_sub(512);
        if let Some(rel_open) = rfind_subslice(&pdf[lookback_start..pos], b"<<") {
            let d_start = lookback_start + rel_open;
            if let Some((ds, de)) = scan_balanced_pdf_dict(pdf, d_start) {
                let entries = parse_pdf_dict_entries(&pdf[ds..de]);
                if dict_get(&entries, b"Type") == Some(b"/EmbeddedFile") {
                    if let Some(raw) = extract_uncompressed_pdf_stream(pdf, &pdf[ds..de], de) {
                        let text = String::from_utf8_lossy(raw).into_owned();
                        if !text.trim().is_empty() {
                            let fname = find_latest_leaf_filespec(pdf).and_then(|(n, _)| n);
                            return Some((text, fname));
                        }
                    }
                }
            }
        }
        search_end = pos;
    }

    // Pass 2: Any uncompressed `.leaf` `/Filespec` attachment added by external PDF tools
    if let Some((fname, (obj_id, gen_num))) = find_latest_leaf_filespec(pdf) {
        if let Some(body) = find_latest_pdf_obj_body(pdf, obj_id, gen_num) {
            let d_start = skip_pdf_ws_and_comments(body, 0);
            if let Some((ds, de)) = scan_balanced_pdf_dict(body, d_start) {
                if let Some(raw) = extract_uncompressed_pdf_stream(body, &body[ds..de], de) {
                    let text = String::from_utf8_lossy(raw).into_owned();
                    if !text.trim().is_empty() {
                        return Some((text, fname));
                    }
                }
            }
        }
    }

    None
}

/// Extracts an embedded UTF-8 `.leaf` document from a stamped PDF (or external `.leaf` attachment).
pub fn extract_leaf_from_pdf(pdf: &[u8]) -> Option<String> {
    extract_leaf_from_pdf_with_name(pdf).map(|(text, _)| text)
}

// ============================================================================
// EPUB (ZIP + RFC 1951 Raw DEFLATE + OPF Spine -> Single-Source Treatise Import)
// ============================================================================

struct BitReader<'a> {
    src: &'a [u8],
    pos: usize,
    bitbuf: u32,
    bitcnt: u8,
}

impl<'a> BitReader<'a> {
    fn new(src: &'a [u8]) -> Self {
        Self {
            src,
            pos: 0,
            bitbuf: 0,
            bitcnt: 0,
        }
    }

    fn bits(&mut self, need: u8) -> Result<u32, String> {
        if need == 0 {
            return Ok(0);
        }
        while self.bitcnt < need {
            let b = *self
                .src
                .get(self.pos)
                .ok_or_else(|| "Unexpected EOF in DEFLATE stream".to_string())?;
            self.pos += 1;
            self.bitbuf |= u32::from(b) << self.bitcnt;
            self.bitcnt += 8;
        }
        let val = self.bitbuf & ((1u32 << need) - 1);
        self.bitbuf >>= need;
        self.bitcnt -= need;
        Ok(val)
    }

    fn align_byte(&mut self) {
        self.bitbuf = 0;
        self.bitcnt = 0;
    }

    fn read_bytes(&mut self, count: usize) -> Result<&'a [u8], String> {
        let end = self
            .pos
            .checked_add(count)
            .ok_or_else(|| "DEFLATE byte count overflow".to_string())?;
        let slice = self
            .src
            .get(self.pos..end)
            .ok_or_else(|| "Unexpected EOF in stored DEFLATE block".to_string())?;
        self.pos = end;
        Ok(slice)
    }
}

struct HuffTable {
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl HuffTable {
    fn build(lengths: &[u8]) -> Result<Self, String> {
        let mut counts = [0u16; 16];
        for &len in lengths {
            if len > 15 {
                return Err("Invalid Huffman code length".to_string());
            }
            if len > 0 {
                counts[len as usize] = counts[len as usize]
                    .checked_add(1)
                    .ok_or_else(|| "Huffman table overflow".to_string())?;
            }
        }
        let mut left: i32 = 1;
        for len in 1..=15 {
            left <<= 1;
            left -= i32::from(counts[len]);
            if left < 0 {
                return Err("Oversubscribed Huffman table".to_string());
            }
        }
        let mut offs = [0u16; 16];
        for len in 1..15 {
            offs[len + 1] = offs[len] + counts[len];
        }
        let total: usize = counts.iter().skip(1).map(|&c| c as usize).sum();
        let mut symbols = vec![0u16; total];
        for (sym, &len) in lengths.iter().enumerate() {
            if len > 0 {
                let idx = offs[len as usize] as usize;
                symbols[idx] = sym as u16;
                offs[len as usize] += 1;
            }
        }
        Ok(Self { counts, symbols })
    }

    fn decode(&self, br: &mut BitReader<'_>) -> Result<u16, String> {
        let mut code: i32 = 0;
        let mut first: i32 = 0;
        let mut index: usize = 0;
        for len in 1..=15 {
            code |= br.bits(1)? as i32;
            let count = i32::from(self.counts[len]);
            if code - count < first {
                let pos = index + (code - first) as usize;
                return self
                    .symbols
                    .get(pos)
                    .copied()
                    .ok_or_else(|| "Invalid Huffman symbol index".to_string());
            }
            index += count as usize;
            first = (first + count) << 1;
            code <<= 1;
        }
        Err("Invalid Huffman code in DEFLATE stream".to_string())
    }
}

fn inflate_codes(
    br: &mut BitReader<'_>,
    lit_table: &HuffTable,
    dist_table: &HuffTable,
    out: &mut Vec<u8>,
    max_out: usize,
) -> Result<(), String> {
    const LEN_BASE: [u16; 29] = [
        3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115,
        131, 163, 195, 227, 258,
    ];
    const LEN_EXTRA: [u8; 29] = [
        0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
    ];
    const DIST_BASE: [u16; 30] = [
        1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
        2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
    ];
    const DIST_EXTRA: [u8; 30] = [
        0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12,
        13, 13,
    ];

    loop {
        let sym = lit_table.decode(br)?;
        if sym < 256 {
            if out.len() >= max_out {
                return Err("DEFLATE output exceeds maximum bound".to_string());
            }
            out.push(sym as u8);
        } else if sym == 256 {
            return Ok(());
        } else {
            let len_idx = (sym as usize).saturating_sub(257);
            if len_idx >= LEN_BASE.len() {
                return Err("Invalid DEFLATE length symbol".to_string());
            }
            let length = usize::from(LEN_BASE[len_idx]) + br.bits(LEN_EXTRA[len_idx])? as usize;
            let dist_sym = dist_table.decode(br)? as usize;
            if dist_sym >= DIST_BASE.len() {
                return Err("Invalid DEFLATE distance symbol".to_string());
            }
            let dist = usize::from(DIST_BASE[dist_sym]) + br.bits(DIST_EXTRA[dist_sym])? as usize;
            if dist == 0 || dist > out.len() {
                return Err("Invalid DEFLATE back-reference distance".to_string());
            }
            if out.len().saturating_add(length) > max_out {
                return Err("DEFLATE output exceeds maximum bound".to_string());
            }
            for _ in 0..length {
                let b = out[out.len() - dist];
                out.push(b);
            }
        }
    }
}

/// Zero-dependency, `#![forbid(unsafe_code)]`, bounded RFC 1951 raw DEFLATE decoder.
fn inflate_raw(src: &[u8], max_out: usize) -> Result<Vec<u8>, String> {
    let mut br = BitReader::new(src);
    let mut out = Vec::with_capacity(src.len().saturating_mul(2).min(max_out));
    loop {
        let bfinal = br.bits(1)?;
        let btype = br.bits(2)?;
        match btype {
            0 => {
                br.align_byte();
                let hdr = br.read_bytes(4)?;
                let len = u16::from_le_bytes([hdr[0], hdr[1]]);
                let nlen = u16::from_le_bytes([hdr[2], hdr[3]]);
                if len != !nlen {
                    return Err("Corrupt stored DEFLATE block length".to_string());
                }
                let n = usize::from(len);
                if out.len().saturating_add(n) > max_out {
                    return Err("DEFLATE output exceeds maximum bound".to_string());
                }
                out.extend_from_slice(br.read_bytes(n)?);
            }
            1 => {
                let mut lit_lens = [0u8; 288];
                lit_lens[..=143].fill(8);
                lit_lens[144..=255].fill(9);
                lit_lens[256..=279].fill(7);
                lit_lens[280..=287].fill(8);
                let dist_lens = [5u8; 32];
                let lit_table = HuffTable::build(&lit_lens)?;
                let dist_table = HuffTable::build(&dist_lens)?;
                inflate_codes(&mut br, &lit_table, &dist_table, &mut out, max_out)?;
            }
            2 => {
                const CL_ORDER: [usize; 19] = [
                    16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15,
                ];
                let hlit = br.bits(5)? as usize + 257;
                let hdist = br.bits(5)? as usize + 1;
                let hclen = br.bits(4)? as usize + 4;
                if hlit > 286 || hdist > 30 {
                    return Err("Invalid dynamic DEFLATE header".to_string());
                }
                let mut cl_lens = [0u8; 19];
                for &slot in CL_ORDER.iter().take(hclen) {
                    cl_lens[slot] = br.bits(3)? as u8;
                }
                let cl_table = HuffTable::build(&cl_lens)?;
                let total_codes = hlit + hdist;
                let mut lengths = Vec::with_capacity(total_codes);
                while lengths.len() < total_codes {
                    let sym = cl_table.decode(&mut br)?;
                    match sym {
                        0..=15 => lengths.push(sym as u8),
                        16 => {
                            let prev = *lengths
                                .last()
                                .ok_or_else(|| "Invalid DEFLATE repeat code".to_string())?;
                            let repeat = br.bits(2)? as usize + 3;
                            if lengths.len() + repeat > total_codes {
                                return Err("DEFLATE code length repeat overflow".to_string());
                            }
                            lengths.resize(lengths.len() + repeat, prev);
                        }
                        17 => {
                            let repeat = br.bits(3)? as usize + 3;
                            if lengths.len() + repeat > total_codes {
                                return Err("DEFLATE zero repeat overflow".to_string());
                            }
                            lengths.resize(lengths.len() + repeat, 0);
                        }
                        18 => {
                            let repeat = br.bits(7)? as usize + 11;
                            if lengths.len() + repeat > total_codes {
                                return Err("DEFLATE long zero repeat overflow".to_string());
                            }
                            lengths.resize(lengths.len() + repeat, 0);
                        }
                        _ => return Err("Invalid code-length symbol".to_string()),
                    }
                }
                if lengths[256] == 0 {
                    return Err("DEFLATE block missing end-of-block symbol".to_string());
                }
                let lit_table = HuffTable::build(&lengths[..hlit])?;
                let dist_table = HuffTable::build(&lengths[hlit..])?;
                inflate_codes(&mut br, &lit_table, &dist_table, &mut out, max_out)?;
            }
            _ => return Err("Invalid DEFLATE block type".to_string()),
        }
        if bfinal != 0 {
            break;
        }
    }
    Ok(out)
}

struct ZipEntry {
    name: String,
    method: u16,
    crc: u32,
    comp_size: usize,
    uncomp_size: usize,
    local_offset: usize,
}

struct ZipArchive<'a> {
    bytes: &'a [u8],
    entries: Vec<ZipEntry>,
}

fn read_u16_le(bytes: &[u8], off: usize) -> Option<u16> {
    let s = bytes.get(off..off.checked_add(2)?)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

fn read_u32_le(bytes: &[u8], off: usize) -> Option<u32> {
    let s = bytes.get(off..off.checked_add(4)?)?;
    Some(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

impl<'a> ZipArchive<'a> {
    fn parse(bytes: &'a [u8]) -> Result<Self, String> {
        if bytes.len() < 22 || bytes.len() > MAX_CONTAINER_BYTES {
            return Err("Invalid ZIP size".to_string());
        }
        let min_eocd = bytes.len().saturating_sub(65_557);
        let mut eocd_off = None;
        let mut i = bytes.len() - 22;
        loop {
            if bytes[i..i + 4] == ZIP_EOCD_SIG {
                let comment_len = usize::from(read_u16_le(bytes, i + 20).unwrap_or(0));
                if i + 22 + comment_len == bytes.len() {
                    eocd_off = Some(i);
                    break;
                }
            }
            if i == min_eocd {
                break;
            }
            i -= 1;
        }
        let eocd = eocd_off.ok_or_else(|| "Missing ZIP End of Central Directory".to_string())?;
        let cd_count = usize::from(read_u16_le(bytes, eocd + 10).ok_or("Truncated EOCD")?);
        let cd_size = read_u32_le(bytes, eocd + 12).ok_or("Truncated EOCD")? as usize;
        let cd_off = read_u32_le(bytes, eocd + 16).ok_or("Truncated EOCD")? as usize;
        if cd_count > MAX_EPUB_ENTRIES {
            return Err("ZIP archive exceeds entry limit".to_string());
        }
        let cd_end = cd_off
            .checked_add(cd_size)
            .ok_or_else(|| "ZIP central directory overflow".to_string())?;
        if cd_end > eocd {
            return Err("ZIP central directory out of bounds".to_string());
        }

        let mut entries = Vec::with_capacity(cd_count.min(256));
        let mut cur = cd_off;
        while cur < cd_end && entries.len() < MAX_EPUB_ENTRIES {
            if bytes.get(cur..cur + 4) != Some(&ZIP_CD_SIG) {
                return Err("Invalid ZIP central directory signature".to_string());
            }
            let method = read_u16_le(bytes, cur + 10).ok_or("Truncated CD header")?;
            let crc = read_u32_le(bytes, cur + 16).ok_or("Truncated CD header")?;
            let comp_size = read_u32_le(bytes, cur + 20).ok_or("Truncated CD header")? as usize;
            let uncomp_size = read_u32_le(bytes, cur + 24).ok_or("Truncated CD header")? as usize;
            let name_len = usize::from(read_u16_le(bytes, cur + 28).ok_or("Truncated CD header")?);
            let extra_len = usize::from(read_u16_le(bytes, cur + 30).ok_or("Truncated CD header")?);
            let comm_len = usize::from(read_u16_le(bytes, cur + 32).ok_or("Truncated CD header")?);
            let local_offset = read_u32_le(bytes, cur + 42).ok_or("Truncated CD header")? as usize;
            let name_start = cur + 46;
            let name_end = name_start + name_len;
            let name_bytes = bytes
                .get(name_start..name_end)
                .ok_or("Truncated ZIP entry filename")?;
            let name = String::from_utf8_lossy(name_bytes).replace('\\', "/");
            entries.push(ZipEntry {
                name,
                method,
                crc,
                comp_size,
                uncomp_size,
                local_offset,
            });
            cur = name_end
                .checked_add(extra_len)
                .and_then(|v| v.checked_add(comm_len))
                .ok_or("ZIP central directory cursor overflow")?;
        }
        Ok(Self { bytes, entries })
    }

    fn find_entry_ci(&self, target: &str) -> Option<&ZipEntry> {
        self.entries
            .iter()
            .find(|e| e.name == target)
            .or_else(|| {
                self.entries
                    .iter()
                    .find(|e| e.name.eq_ignore_ascii_case(target))
            })
    }

    fn read_entry(&self, entry: &ZipEntry, max_bytes: usize) -> Result<Vec<u8>, String> {
        let limit = max_bytes.min(MAX_EPUB_ENTRY_BYTES);
        if entry.uncomp_size > limit {
            return Err("ZIP entry exceeds size limit".to_string());
        }
        let off = entry.local_offset;
        if self.bytes.get(off..off + 4) != Some(&ZIP_LOCAL_SIG) {
            return Err("Invalid ZIP local header signature".to_string());
        }
        let fname_len = usize::from(read_u16_le(self.bytes, off + 26).ok_or("Truncated local header")?);
        let extra_len = usize::from(read_u16_le(self.bytes, off + 28).ok_or("Truncated local header")?);
        let data_start = off
            .checked_add(30)
            .and_then(|v| v.checked_add(fname_len))
            .and_then(|v| v.checked_add(extra_len))
            .ok_or("ZIP data offset overflow")?;
        let data_end = data_start
            .checked_add(entry.comp_size)
            .ok_or("ZIP data end overflow")?;
        let comp = self
            .bytes
            .get(data_start..data_end)
            .ok_or("Truncated ZIP entry payload")?;
        let raw = match entry.method {
            0 => {
                if comp.len() > limit {
                    return Err("Stored ZIP entry exceeds size limit".to_string());
                }
                comp.to_vec()
            }
            8 => inflate_raw(comp, limit)?,
            other => return Err(format!("Unsupported ZIP compression method {other}")),
        };
        if crc32(&raw) != entry.crc {
            return Err("ZIP entry CRC-32 mismatch".to_string());
        }
        Ok(raw)
    }
}

fn xml_attr_value(tag_attrs: &str, name: &str) -> Option<String> {
    let bytes = tag_attrs.as_bytes();
    let name_b = name.as_bytes();
    let len = bytes.len();
    let nlen = name_b.len();
    let mut i = 0usize;
    while i + nlen < len {
        let at_start = i == 0 || bytes[i - 1].is_ascii_whitespace();
        if at_start
            && bytes[i..i + nlen].eq_ignore_ascii_case(name_b)
            && bytes
                .get(i + nlen)
                .is_some_and(|b| *b == b'=' || b.is_ascii_whitespace())
        {
            let mut j = i + nlen;
            while j < len && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            if j < len && bytes[j] == b'=' {
                j += 1;
                while j < len && bytes[j].is_ascii_whitespace() {
                    j += 1;
                }
                if j < len && (bytes[j] == b'"' || bytes[j] == b'\'') {
                    let quote = bytes[j] as char;
                    let start = j + 1;
                    if let Some(end_rel) = tag_attrs[start..].find(quote) {
                        return Some(crate::decode_html_entities(
                            &tag_attrs[start..start + end_rel],
                        ));
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn extract_xml_element_text(xml: &str, tag_suffix: &str) -> Option<String> {
    let low = xml.to_ascii_lowercase();
    let needle = format!("<{}", tag_suffix.to_ascii_lowercase());
    let mut search_from = 0usize;
    while let Some(rel) = low[search_from..].find(&needle) {
        let start = search_from + rel;
        let after = start + needle.len();
        let next = low.as_bytes().get(after).copied();
        if !matches!(next, Some(b'>' | b' ' | b'\t' | b'\r' | b'\n')) {
            search_from = after;
            continue;
        }
        let gt_rel = low[after..].find('>')?;
        if low[after..after + gt_rel].trim_end().ends_with('/') {
            search_from = after + gt_rel + 1;
            continue;
        }
        let inner_start = after + gt_rel + 1;
        let close_needle = format!("</{}>", tag_suffix.to_ascii_lowercase());
        let end_rel = low[inner_start..].find(&close_needle)?;
        let raw = &xml[inner_start..inner_start + end_rel];
        let mut plain = String::with_capacity(raw.len());
        let mut in_tag = false;
        for ch in raw.chars() {
            match ch {
                '<' => in_tag = true,
                '>' => in_tag = false,
                _ if !in_tag => plain.push(ch),
                _ => {}
            }
        }
        let cleaned = crate::decode_html_entities(&plain)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
        search_from = inner_start + end_rel + close_needle.len();
    }
    None
}

fn decode_percent_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(val) = u8::from_str_radix(&raw[i + 1..i + 3], 16) {
                out.push(val);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn resolve_zip_rel_path(base_dir: &str, href: &str) -> String {
    let no_frag = href.split(['#', '?']).next().unwrap_or(href);
    let decoded = decode_percent_path(no_frag).replace('\\', "/");
    let combined = if base_dir.is_empty() || decoded.starts_with('/') {
        decoded.trim_start_matches('/').to_string()
    } else {
        format!("{base_dir}/{decoded}")
    };
    let mut segs: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                segs.pop();
            }
            other => segs.push(other),
        }
    }
    segs.join("/")
}

fn format_epub_author_actor(author: &str) -> Option<String> {
    let clean = author.trim().replace('"', "");
    if clean.is_empty() {
        return None;
    }
    let candidate = format!("source:{clean}");
    if interleaf_core::parser::parse_actor(&candidate).is_some() {
        Some(candidate)
    } else {
        crate::commentary::slugify_source_actor(&clean)
    }
}

fn slugify_filename_stem(title: &str) -> Option<String> {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
    }
    let clean = slug.trim_matches('-');
    if clean.is_empty() {
        None
    } else {
        Some(clean[..clean.len().min(60)].trim_end_matches('-').to_string())
    }
}

fn extract_leaf_from_epub_with_name(bytes: &[u8]) -> Option<(String, Option<String>)> {
    let zip = ZipArchive::parse(bytes).ok()?;
    let container_entry = zip.find_entry_ci("META-INF/container.xml")?;
    let container_raw = zip.read_entry(container_entry, 256 * 1024).ok()?;
    let container_xml = String::from_utf8(container_raw).ok()?;

    // Locate OPF path from <rootfile ... full-path="..."/>
    let mut opf_path: Option<String> = None;
    let low_c = container_xml.to_ascii_lowercase();
    let mut cur = 0usize;
    while let Some(rel) = low_c[cur..].find("<rootfile") {
        let start = cur + rel + 9;
        let Some(gt) = container_xml[start..].find('>') else {
            break;
        };
        let attrs = &container_xml[start..start + gt];
        if let Some(fp) = xml_attr_value(attrs, "full-path") {
            opf_path = Some(decode_percent_path(&fp).trim_start_matches('/').to_string());
            break;
        }
        cur = start + gt + 1;
    }
    let opf_path = opf_path?;
    let opf_dir = opf_path.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let opf_entry = zip.find_entry_ci(&opf_path)?;
    let opf_raw = zip.read_entry(opf_entry, 1024 * 1024).ok()?;
    let opf_xml = String::from_utf8(opf_raw).ok()?;

    let title = extract_xml_element_text(&opf_xml, "dc:title")
        .or_else(|| extract_xml_element_text(&opf_xml, "title"));
    let creator = extract_xml_element_text(&opf_xml, "dc:creator")
        .or_else(|| extract_xml_element_text(&opf_xml, "creator"));
    let author_actor = creator.as_deref().and_then(format_epub_author_actor);

    // Parse <manifest> items: id -> (href, is_html, is_nav)
    let mut manifest: std::collections::BTreeMap<String, (String, bool, bool)> =
        std::collections::BTreeMap::new();
    let low_o = opf_xml.to_ascii_lowercase();
    let mut pos = 0usize;
    while let Some(rel) = low_o[pos..].find("<item") {
        let after = pos + rel + 5;
        if !matches!(low_o.as_bytes().get(after), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            pos = after;
            continue;
        }
        let Some(gt) = opf_xml[after..].find('>') else {
            break;
        };
        let attrs = &opf_xml[after..after + gt];
        if let (Some(id), Some(href)) = (xml_attr_value(attrs, "id"), xml_attr_value(attrs, "href")) {
            let media = xml_attr_value(attrs, "media-type")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let props = xml_attr_value(attrs, "properties")
                .unwrap_or_default()
                .to_ascii_lowercase();
            let is_html = media.contains("html")
                || href.to_ascii_lowercase().ends_with(".xhtml")
                || href.to_ascii_lowercase().ends_with(".html")
                || href.to_ascii_lowercase().ends_with(".htm");
            let is_nav = props.split_whitespace().any(|p| p == "nav");
            manifest.insert(id, (href, is_html, is_nav));
        }
        pos = after + gt + 1;
    }

    // Walk <spine> itemrefs in reading order
    let mut chapter_chunks: Vec<String> = Vec::new();
    let mut total_bytes = 0usize;
    let mut spos = 0usize;
    while let Some(rel) = low_o[spos..].find("<itemref") {
        let after = spos + rel + 8;
        if !matches!(low_o.as_bytes().get(after), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            spos = after;
            continue;
        }
        let Some(gt) = opf_xml[after..].find('>') else {
            break;
        };
        let attrs = &opf_xml[after..after + gt];
        spos = after + gt + 1;
        if xml_attr_value(attrs, "linear")
            .is_some_and(|v| v.eq_ignore_ascii_case("no"))
        {
            continue;
        }
        let Some(idref) = xml_attr_value(attrs, "idref") else {
            continue;
        };
        let Some((href, is_html, is_nav)) = manifest.get(&idref) else {
            continue;
        };
        if !is_html || *is_nav {
            continue;
        }
        let entry_path = resolve_zip_rel_path(opf_dir, href);
        let Some(entry) = zip.find_entry_ci(&entry_path) else {
            continue;
        };
        let remaining = MAX_EPUB_TOTAL_TEXT_BYTES.saturating_sub(total_bytes);
        if remaining == 0 {
            break;
        }
        let Ok(raw) = zip.read_entry(entry, remaining) else {
            continue;
        };
        total_bytes += raw.len();
        let xhtml = String::from_utf8_lossy(&raw);
        let md = crate::html_to_import_text_with_options(&xhtml, true);
        let trimmed = md.trim();
        if !trimmed.is_empty() {
            chapter_chunks.push(trimmed.to_string());
        }
    }

    if chapter_chunks.is_empty() {
        return None;
    }

    let combined_md = chapter_chunks.join("\n\n");
    let mut extra_tags = Vec::new();
    if let Some(ref t) = title {
        if let Some(tag) = interleaf_core::workspace::normalize_tag(t) {
            if tag.len() > 2 && tag.len() <= 36 {
                extra_tags.push(tag);
            }
        }
    }
    let imported = crate::import_to_leaf(
        &combined_md,
        &crate::ImportOptions {
            format: Some("markdown".into()),
            by: author_actor,
            title: title.clone(),
            extra_tags,
            ..Default::default()
        },
    );
    let total_artifacts = imported.imported_marks
        + imported.imported_notes
        + imported.imported_xrefs
        + imported.imported_reads;
    if total_artifacts == 0 || imported.source.trim().is_empty() {
        return None;
    }

    let filename = title
        .as_deref()
        .and_then(slugify_filename_stem)
        .map(|s| format!("{s}.leaf"));
    Some((imported.source, filename))
}

pub fn extract_leaf_from_epub(bytes: &[u8]) -> Option<String> {
    extract_leaf_from_epub_with_name(bytes).map(|(leaf, _)| leaf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minimal_png() -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&PNG_SIG);
        // Minimal 1x1 RGBA IHDR
        let ihdr_data: [u8; 13] = [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0];
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(b"IHDR");
        ihdr.extend_from_slice(&ihdr_data);
        out.extend_from_slice(&(ihdr_data.len() as u32).to_be_bytes());
        out.extend_from_slice(&ihdr);
        out.extend_from_slice(&crc32(&ihdr).to_be_bytes());
        // IEND
        out.extend_from_slice(&0u32.to_be_bytes());
        out.extend_from_slice(&PNG_IEND);
        out.extend_from_slice(&crc32(&PNG_IEND).to_be_bytes());
        out
    }

    fn minimal_classic_pdf() -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.4\n");
        let off1 = out.len();
        out.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        let off2 = out.len();
        out.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
        let off3 = out.len();
        out.extend_from_slice(
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
        );
        let xref_off = out.len();
        out.extend_from_slice(
            format!(
                "xref\n0 4\n0000000000 65535 f \n{off1:010} 00000 n \n{off2:010} 00000 n \n{off3:010} 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n{xref_off}\n%%EOF\n"
            )
            .as_bytes(),
        );
        out
    }

    fn minimal_xref_stream_pdf() -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"%PDF-1.7\n");
        let off1 = out.len();
        out.extend_from_slice(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        let off2 = out.len();
        out.extend_from_slice(b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
        let off3 = out.len();
        out.extend_from_slice(
            b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n",
        );
        let off4 = out.len();
        let mut s = Vec::new();
        // obj 0 free
        s.extend_from_slice(&[0u8, 0, 0, 0, 0, 0xFF, 0xFF]);
        for off in [off1, off2, off3, off4] {
            s.push(1u8);
            s.extend_from_slice(&(off as u32).to_be_bytes());
            s.extend_from_slice(&0u16.to_be_bytes());
        }
        out.extend_from_slice(
            format!(
                "4 0 obj\n<< /Type /XRef /Size 5 /Root 1 0 R /W [1 4 2] /Length {} >>\nstream\n",
                s.len()
            )
            .as_bytes(),
        );
        out.extend_from_slice(&s);
        out.extend_from_slice(format!("\nendstream\nendobj\nstartxref\n{off4}\n%%EOF\n").as_bytes());
        out
    }

    #[test]
    fn crc32_and_base64_vectors() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        let raw = b"Interleaf \x00\x01\xFE\xFF \xF0\x9F\x93\x96";
        let enc = encode_base64(raw);
        assert_eq!(decode_base64(&enc).unwrap(), raw);
        assert_eq!(decode_base64("").unwrap(), b"");
    }

    #[test]
    fn png_roundtrip_and_idempotency() {
        let png = minimal_png();
        assert_eq!(extract_leaf_from_png(&png), None);

        let leaf1 = "title \"Romans 8\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note: #grace\n    No condemnation — G2631.\n";
        let stamped1 = embed_leaf_in_png(&png, leaf1).unwrap();
        assert_eq!(extract_leaf_from_png(&stamped1).as_deref(), Some(leaf1));

        let leaf2 = "by human:dylan\n@ROM.8.28\n  mark gold \"all things work together\"\n";
        let stamped2 = embed_leaf_in_png(&stamped1, leaf2).unwrap();
        assert_eq!(extract_leaf_from_png(&stamped2).as_deref(), Some(leaf2));
        // Idempotent replacement: old text must not remain duplicated inside PNG
        assert!(find_subslice(&stamped2, b"G2631").is_none());
    }

    #[test]
    fn classic_pdf_roundtrip_idempotency_and_external_attachment() {
        let pdf = minimal_classic_pdf();
        assert_eq!(extract_leaf_from_pdf(&pdf), None);

        let leaf1 = "title \"Handout\"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  note:\n    Forensic acquittal.\n";
        let stamped1 = embed_leaf_in_pdf(&pdf, leaf1, "romans-8.leaf").unwrap();
        let res1 = extract_leaf_from_container(&stamped1);
        assert_eq!(res1.format, Some(ContainerFormat::Pdf));
        assert_eq!(res1.leaf.as_deref(), Some(leaf1));
        assert_eq!(res1.filename.as_deref(), Some("romans-8.leaf"));
        // Verify raw UTF-8 .leaf is directly readable inside PDF without Interleaf software
        assert!(find_subslice(&stamped1, b"Forensic acquittal.").is_some());
        assert!(find_subslice(&stamped1, b"/EmbeddedFiles").is_some());
        assert!(find_subslice(&stamped1, b"/AF [").is_some());

        // Re-stamping appends a newer incremental update; extract must return latest revision
        let leaf2 = "by human:dylan\n@ROM.8.38-39\n  note:\n    Nothing can separate us.\n";
        let stamped2 = embed_leaf_in_pdf(&stamped1, leaf2, "romans-8-v2.leaf").unwrap();
        let res2 = extract_leaf_from_container(&stamped2);
        assert_eq!(res2.leaf.as_deref(), Some(leaf2));
        assert_eq!(res2.filename.as_deref(), Some("romans-8-v2.leaf"));
    }

    #[test]
    fn pdf17_xref_stream_roundtrip() {
        let pdf = minimal_xref_stream_pdf();
        let leaf = "by human:dylan\n@PSA.23.1\n  mark gold \"The LORD is my shepherd\"\n";
        let stamped = embed_leaf_in_pdf(&pdf, leaf, "psalm-23.leaf").unwrap();
        assert!(find_subslice(&stamped, b"/Type /XRef").is_some());
        assert!(find_subslice(&stamped, b"/Prev ").is_some());
        assert_eq!(extract_leaf_from_pdf(&stamped).as_deref(), Some(leaf));
    }

    #[test]
    fn external_pdf_filespec_without_interleaf_marker_extracts() {
        let external_pdf = b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(notes.leaf) 3 0 R] >> >> >>\nendobj\n3 0 obj\n<< /Type /Filespec /F (notes.leaf) /UF (notes.leaf) /EF << /F 4 0 R >> >>\nendobj\n4 0 obj\n<< /Type /EmbeddedFile /Length 36 >>\nstream\nby human:dylan\n@GEN.1.1\n  mark gold\n\nendstream\nendobj\n%%EOF\n";
        let res = extract_leaf_from_container(external_pdf);
        assert_eq!(res.format, Some(ContainerFormat::Pdf));
        assert_eq!(res.filename.as_deref(), Some("notes.leaf"));
        assert_eq!(
            res.leaf.as_deref(),
            Some("by human:dylan\n@GEN.1.1\n  mark gold\n")
        );
    }

    #[test]
    fn encrypted_pdf_and_malformed_inputs_fail_closed() {
        let enc_pdf = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\nxref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<< /Size 2 /Root 1 0 R /Encrypt 9 0 R >>\nstartxref\n58\n%%EOF\n";
        assert!(embed_leaf_in_pdf(enc_pdf, "by human:dylan\n", "a.leaf").is_err());

        // Huge bogus PNG chunk length must not panic or wrap
        let mut evil_png = Vec::from(PNG_SIG);
        evil_png.extend_from_slice(&0xFFFF_FFFFu32.to_be_bytes());
        evil_png.extend_from_slice(b"iTXt");
        evil_png.extend_from_slice(&[0u8; 32]);
        assert_eq!(extract_leaf_from_png(&evil_png), None);
        assert!(embed_leaf_in_png(&evil_png, "by human:dylan\n").is_err());
    }

    fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut cd = Vec::new();
        for &(name, data) in entries {
            let local_off = out.len() as u32;
            let c = crc32(data);
            let nb = name.as_bytes();
            out.extend_from_slice(&ZIP_LOCAL_SIG);
            out.extend_from_slice(&20u16.to_le_bytes()); // version needed
            out.extend_from_slice(&0u16.to_le_bytes()); // flags
            out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = stored
            out.extend_from_slice(&0u16.to_le_bytes()); // mod time
            out.extend_from_slice(&0u16.to_le_bytes()); // mod date
            out.extend_from_slice(&c.to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(nb.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra len
            out.extend_from_slice(nb);
            out.extend_from_slice(data);

            cd.extend_from_slice(&ZIP_CD_SIG);
            cd.extend_from_slice(&20u16.to_le_bytes()); // version made
            cd.extend_from_slice(&20u16.to_le_bytes()); // version needed
            cd.extend_from_slice(&0u16.to_le_bytes()); // flags
            cd.extend_from_slice(&0u16.to_le_bytes()); // method 0
            cd.extend_from_slice(&0u16.to_le_bytes()); // time
            cd.extend_from_slice(&0u16.to_le_bytes()); // date
            cd.extend_from_slice(&c.to_le_bytes());
            cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(nb.len() as u16).to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes()); // extra
            cd.extend_from_slice(&0u16.to_le_bytes()); // comment
            cd.extend_from_slice(&0u16.to_le_bytes()); // disk
            cd.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
            cd.extend_from_slice(&0u32.to_le_bytes()); // external attrs
            cd.extend_from_slice(&local_off.to_le_bytes());
            cd.extend_from_slice(nb);
        }
        let cd_off = out.len() as u32;
        let cd_size = cd.len() as u32;
        out.extend_from_slice(&cd);
        out.extend_from_slice(&ZIP_EOCD_SIG);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_off.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn deflate_inflate_raw_stored_fixed_and_bounds() {
        // Stored block: BFINAL=1, BTYPE=00 -> 0x01, LEN=5, NLEN=!5, "hello"
        let stored = [0x01u8, 0x05, 0x00, 0xFA, 0xFF, b'h', b'e', b'l', b'l', b'o'];
        assert_eq!(inflate_raw(&stored, 64).unwrap(), b"hello");
        // Bound check (zip bomb guard)
        assert!(inflate_raw(&stored, 3).is_err());

        // Fixed Huffman RFC 1951 vector for "hellohello" (uses LZ77 back-reference)
        let fixed_hello = [0xCB, 0x48, 0xCD, 0xC9, 0xC9, 0xCF, 0x00, 0x11, 0x00];
        let out = inflate_raw(&fixed_hello, 64).unwrap();
        assert_eq!(out, b"hellohello");

        // Dynamic Huffman (BTYPE=2) RFC 1951 vector generated by zlib wbits=-15
        let dynamic_bytes: [u8; 140] = [
            213, 140, 193, 10, 194, 48, 16, 68, 127, 101, 188, 181, 160, 139, 105, 21, 20, 111,
            245, 164, 32, 120, 246, 22, 205, 218, 4, 98, 86, 146, 149, 226, 223, 27, 253, 11, 97,
            24, 118, 134, 183, 51, 176, 151, 232, 230, 240, 50, 97, 20, 113, 176, 201, 253, 194,
            51, 178, 45, 54, 41, 66, 85, 193, 93, 50, 174, 153, 213, 103, 78, 80, 129, 155, 56,
            198, 122, 140, 181, 226, 140, 144, 240, 74, 65, 223, 51, 52, 231, 66, 48, 125, 79, 166,
            197, 240, 183, 227, 7, 76, 161, 82, 163, 253, 49, 213, 30, 104, 46, 124, 243, 21, 88,
            210, 102, 177, 109, 191, 127, 123, 159, 67, 81, 52, 71, 241, 9, 198, 208, 186, 219,
            225, 100, 85, 9, 221, 138, 122, 211, 210, 7,
        ];
        let expected_dyn = concat!(
            "Behold, how good and how pleasant it is for brethren to dwell together in unity! (Ps. 133.1) ",
            "Behold, how good and how pleasant it is for brethren to dwell together in unity! (Ps. 133.1) ",
            "Behold, how good and how pleasant it is for brethren to dwell together in unity! (Ps. 133.1) ",
            "I will gather them (Zech. 10.8-9) in Christ (John 11.52; Matt. 24.31)."
        );
        assert_eq!(inflate_raw(&dynamic_bytes, 1024).unwrap(), expected_dyn.as_bytes());
    }

    #[test]
    fn epub_container_extracts_deduped_treatise_leaf() {
        let epub = build_stored_zip(&[
            ("mimetype", b"application/epub+zip"),
            (
                "META-INF/container.xml",
                br#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#,
            ),
            (
                "OEBPS/content.opf",
                br#"<?xml version="1.0"?><package><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Life Together</dc:title><dc:creator>Dietrich Bonhoeffer</dc:creator></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="nav" linear="no"/><itemref idref="ch1"/><itemref idref="ch2"/></spine></package>"#,
            ),
            ("OEBPS/nav.xhtml", br#"<html><body><h1>Contents</h1></body></html>"#),
            (
                "OEBPS/ch1.xhtml",
                br#"<html><body><h1><span class="num">I</span>Community</h1><p><span class="sc">behold, how</span> good it is (<a class="bref" href="https://route.bible/psa.133.1">Ps. 133.1</a>).</p><p>Uncited reflection with no verse anchor should be skipped.</p><p>Gather them (<a class="bref" href="https://route.bible/zec.10.8-9">Zech. 10.8, 9</a>) in <i>Christ</i> (<a class="bref" href="https://route.bible/jhn.11.52">John 11.52</a>; <a class="bref" href="https://route.bible/mat.24.31">Matt. 24.31</a>).</p></body></html>"#,
            ),
            (
                "OEBPS/ch2.xhtml",
                br#"<html><body><h1><span class="num">II</span>Ministry</h1><h2>Meekness</h2><p>Think soberly (Rom. 12:3) and be of the same mind (<a href="https://route.bible/rom.12.16">12.16</a>).</p></body></html>"#,
            ),
        ]);

        assert!(is_epub(&epub));
        assert_eq!(detect_container_format(&epub), Some(ContainerFormat::Epub));
        assert!(embed_leaf_in_container(&epub, "by human:dylan\n", None).is_err());

        let res = extract_leaf_from_container(&epub);
        assert_eq!(res.format, Some(ContainerFormat::Epub));
        assert_eq!(res.filename.as_deref(), Some("life-together.leaf"));
        let leaf = res.leaf.expect("expected extracted .leaf");
        let parsed = interleaf_core::parser::parse_document(&leaf);
        assert!(parsed.diagnostics.is_empty(), "diagnostics: {:?}\n{leaf}", parsed.diagnostics);
        assert!(leaf.contains("title \"Life Together\""));
        assert!(leaf.contains("by source:\"Dietrich Bonhoeffer\""));
        assert!(leaf.contains("Behold, how good it is ([[PSA.133.1]])."), "small-caps restored:\n{leaf}");
        assert!(leaf.contains("*Christ*"), "italic emphasis preserved:\n{leaf}");
        assert!(!leaf.contains("Uncited reflection"), "uncited prose skipped:\n{leaf}");
        // Multi-ref paragraph deduped: 1 note at @ZEC.10.8-9 with bidirectional xref <-> to JHN.11.52 and MAT.24.31
        assert_eq!(
            parsed.artifacts.iter().filter(|a| matches!(a, interleaf_core::parser::Artifact::Note { .. })).count(),
            3,
            "expected exactly 3 deduped notes:\n{leaf}"
        );
        assert!(leaf.contains("@ZEC.10.8-9"));
        assert!(leaf.contains("xref <-> MAT.24.31, JHN.11.52") || leaf.contains("xref <-> JHN.11.52, MAT.24.31"), "{leaf}");
        assert!(leaf.contains("chain \"Life Together — I. Community\""), "{leaf}");
        assert!(leaf.contains("chain \"Life Together — II. Ministry\""), "{leaf}");
    }
}
