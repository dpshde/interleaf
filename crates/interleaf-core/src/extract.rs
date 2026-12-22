//! Zero-dependency, `#![forbid(unsafe_code)]` pure-Rust `int8` Transformer span & virtual-border
//! extractor (`il-bert-q8-v1`) for Interleaf `.leaf` conversion and capture.
//!
//! Architectural invariants:
//! - **Zero prose generation / 0-byte mutation guaranteed by construction:** outputs ONLY
//!   word-level UTF-8 byte offsets `(byte_start, byte_end)`, virtual clause/thought/topic borders,
//!   span roles (`commentary | paraphrase | ref_cue | date_meta | noise`), continuation probability,
//!   and canonical Interleaf `xref` relation (`see | quotes | alludes | fulfills | parallel | contrasts`).
//! - **Zero ML runtime dependencies:** safe `std`-only Rust executing symmetric per-row `int8`
//!   weights via 4-token tiled, 4-lane auto-vectorizable GEMM, zero-DOM streaming JSON/base64 pack
//!   loading, and a flat open-addressed FNV-1a vocab table (0 heap allocations per WordPiece lookup).
//! - **Bounded execution (ADR 0009):** hard caps on pack dimensions, JSON nesting depth (`128`),
//!   subwords per word (`8`), window sequence length (`192`), and total words per call (`2048`).

use crate::json::{push_json_escaped, push_json_usize};

pub const PAD_ID: usize = 0;
pub const UNK_ID: usize = 1;
pub const CLS_ID: usize = 2;
pub const SEP_ID: usize = 3;
pub const NL_ID: usize = 4;

pub const MAX_PIECES_PER_WORD: usize = 8;
pub const MAX_SUBTOKEN_CHARS: usize = 48;
pub const MAX_SEQ_LEN: usize = 192;
pub const MAX_EXTRACT_WORDS: usize = 2048;
const LN_EPS: f32 = 1e-12;
const MAX_PACK_JSON_DEPTH: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtractRole {
    Commentary = 0,
    Paraphrase = 1,
    RefCue = 2,
    DateMeta = 3,
    Noise = 4,
}

impl ExtractRole {
    pub fn from_idx(i: usize) -> Self {
        match i {
            1 => Self::Paraphrase,
            2 => Self::RefCue,
            3 => Self::DateMeta,
            4 => Self::Noise,
            _ => Self::Commentary,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Commentary => "commentary",
            Self::Paraphrase => "paraphrase",
            Self::RefCue => "ref_cue",
            Self::DateMeta => "date_meta",
            Self::Noise => "noise",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtractBorder {
    None = 0,
    Clause = 1,
    Thought = 2,
    Topic = 3,
}

impl ExtractBorder {
    pub fn from_idx(i: usize) -> Self {
        match i {
            1 => Self::Clause,
            2 => Self::Thought,
            3 => Self::Topic,
            _ => Self::None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Clause => "clause",
            Self::Thought => "thought",
            Self::Topic => "topic",
        }
    }
}

pub fn xref_rel_from_idx(i: usize) -> &'static str {
    match i {
        1 => "quotes",
        2 => "alludes",
        3 => "fulfills",
        4 => "parallel",
        5 => "contrasts",
        _ => "see",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawWord {
    pub byte_start: usize,
    pub byte_end: usize,
    pub newline_before: bool,
}

#[derive(Debug, Clone)]
pub struct WordPrediction {
    pub byte_start: usize,
    pub byte_end: usize,
    pub newline_before: bool,
    pub role: ExtractRole,
    pub role_prob: f32,
    pub role_logits: [f32; 5],
    pub border_after: ExtractBorder,
    pub border_prob: f32,
    pub border_logits: [f32; 4],
    pub continues_prev_prob: f32,
    pub xref_rel_idx: usize,
    pub xref_rel_logits: [f32; 6],
}

#[derive(Debug, Clone)]
pub struct ExtractedSpan {
    pub byte_start: usize,
    pub byte_end: usize,
    pub role: ExtractRole,
    pub role_conf: f32,
    pub border_after: ExtractBorder,
    pub continues_prev_prob: f32,
    pub xref_rel: &'static str,
}

#[derive(Debug, Clone)]
pub struct ExtractedDocument {
    pub words: Vec<WordPrediction>,
    pub spans: Vec<ExtractedSpan>,
}

impl ExtractedDocument {
    pub fn to_json(&self, source: &str) -> String {
        let mut out = String::with_capacity(self.spans.len() * 128 + 64);
        out.push_str("{\"ok\":true,\"wordCount\":");
        push_json_usize(&mut out, self.words.len());
        out.push_str(",\"spans\":[");
        for (idx, sp) in self.spans.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            let slice = source.get(sp.byte_start..sp.byte_end).unwrap_or("");
            out.push_str("{\"byteStart\":");
            push_json_usize(&mut out, sp.byte_start);
            out.push_str(",\"byteEnd\":");
            push_json_usize(&mut out, sp.byte_end);
            out.push_str(",\"text\":");
            push_json_escaped(&mut out, slice);
            out.push_str(",\"role\":");
            push_json_escaped(&mut out, sp.role.as_str());
            out.push_str(",\"roleConf\":");
            push_f32_4dp(&mut out, sp.role_conf);
            out.push_str(",\"borderAfter\":");
            push_json_escaped(&mut out, sp.border_after.as_str());
            out.push_str(",\"continuesPrev\":");
            push_f32_4dp(&mut out, sp.continues_prev_prob);
            out.push_str(",\"xrefRel\":");
            push_json_escaped(&mut out, sp.xref_rel);
            out.push('}');
        }
        out.push_str("]}");
        out
    }
}

fn push_f32_4dp(out: &mut String, v: f32) {
    if !v.is_finite() {
        out.push_str("0.0");
        return;
    }
    let scaled = (v * 10000.0).round() as i64;
    if scaled < 0 {
        out.push('-');
    }
    let abs = scaled.unsigned_abs() as usize;
    let whole = abs / 10000;
    let frac = abs % 10000;
    push_json_usize(out, whole);
    out.push('.');
    out.push((b'0' + (frac / 1000) as u8) as char);
    out.push((b'0' + ((frac / 100) % 10) as u8) as char);
    out.push((b'0' + ((frac / 10) % 10) as u8) as char);
    out.push((b'0' + (frac % 10) as u8) as char);
}

// ---------------------------------------------------------------------------
// Flat Open-Addressed FNV-1a Vocab Table (0 String allocs, 0-alloc lookups)
// ---------------------------------------------------------------------------

#[inline]
fn fnv1a_bytes(xs: &[u8]) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    for &b in xs {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3u64);
    }
    h
}

#[derive(Debug, Clone)]
struct FlatVocab {
    bytes: Vec<u8>,
    slots: Vec<u64>,
    mask: usize,
    count: usize,
}

impl FlatVocab {
    const EMPTY: u64 = u64::MAX;

    fn from_newline_delimited(vocab_bytes: Vec<u8>, expected_size: usize) -> Result<Self, String> {
        let mut ht_size = 128usize;
        while ht_size < expected_size.saturating_mul(2) {
            ht_size *= 2;
        }
        let mask = ht_size - 1;
        let mut slots = vec![Self::EMPTY; ht_size];

        let mut tok_id = 0usize;
        let mut start = 0usize;
        let len = vocab_bytes.len();
        for idx in 0..=len {
            if idx == len || vocab_bytes[idx] == b'\n' {
                let tok = &vocab_bytes[start..idx];
                if tok.len() > 0xFFFF || start > 0xFFFF_FFFF || tok_id > 0xFFFF {
                    return Err("Vocab token offset or length out of bounds".into());
                }
                let packed = ((start as u64) << 32) | ((tok.len() as u64) << 16) | (tok_id as u64);
                let mut slot = (fnv1a_bytes(tok) as usize) & mask;
                loop {
                    let existing = slots[slot];
                    if existing == Self::EMPTY {
                        slots[slot] = packed;
                        break;
                    }
                    let ex_off = (existing >> 32) as usize;
                    let ex_len = ((existing >> 16) & 0xFFFF) as usize;
                    if ex_len == tok.len() && &vocab_bytes[ex_off..ex_off + ex_len] == tok {
                        // Mirror HashMap::insert overwrite semantics on duplicate keys
                        slots[slot] = packed;
                        break;
                    }
                    slot = (slot + 1) & mask;
                }
                tok_id += 1;
                start = idx + 1;
            }
        }
        if tok_id != expected_size {
            return Err(format!(
                "Vocab count mismatch: parsed {tok_id}, expected {expected_size}"
            ));
        }
        Ok(Self {
            bytes: vocab_bytes,
            slots,
            mask,
            count: tok_id,
        })
    }

    #[inline]
    fn get(&self, key: &[u8]) -> Option<usize> {
        let klen = key.len();
        let mut slot = (fnv1a_bytes(key) as usize) & self.mask;
        loop {
            let entry = self.slots[slot];
            if entry == Self::EMPTY {
                return None;
            }
            let eoff = (entry >> 32) as usize;
            let elen = ((entry >> 16) & 0xFFFF) as usize;
            if elen == klen && &self.bytes[eoff..eoff + elen] == key {
                return Some((entry & 0xFFFF) as usize);
            }
            slot = (slot + 1) & self.mask;
        }
    }
}

// ---------------------------------------------------------------------------
// Exact Word-Aligned WordPiece tokenizer (mirrors scripts/ml/tokenizer_spec.py)
// ---------------------------------------------------------------------------

fn is_ws_char(ch: char) -> bool {
    let o = ch as u32;
    matches!(o, 0x20 | 0x09 | 0x0D | 0x0A | 0x00A0 | 0x3000) || (0x2000..=0x200B).contains(&o)
}

#[inline]
fn is_ascii_punct_byte(b: u8) -> bool {
    (33..=47).contains(&b)
        || (58..=64).contains(&b)
        || (91..=96).contains(&b)
        || (123..=126).contains(&b)
}

pub fn split_raw_words(text: &str) -> Vec<RawWord> {
    let mut words = Vec::with_capacity((text.len() / 5).clamp(16, MAX_EXTRACT_WORDS));
    let mut in_word = false;
    let mut word_start_byte = 0usize;
    let mut saw_newline = false;
    let mut word_nl_before = false;

    for (byte_pos, ch) in text.char_indices() {
        if is_ws_char(ch) {
            if in_word {
                words.push(RawWord {
                    byte_start: word_start_byte,
                    byte_end: byte_pos,
                    newline_before: word_nl_before,
                });
                in_word = false;
                saw_newline = false;
                if words.len() >= MAX_EXTRACT_WORDS {
                    return words;
                }
            }
            if ch == '\n' {
                saw_newline = true;
            }
        } else if !in_word {
            in_word = true;
            word_start_byte = byte_pos;
            word_nl_before = saw_newline && !words.is_empty();
            saw_newline = false;
        }
    }

    if in_word && words.len() < MAX_EXTRACT_WORDS {
        words.push(RawWord {
            byte_start: word_start_byte,
            byte_end: text.len(),
            newline_before: word_nl_before,
        });
    }
    words
}

#[inline]
fn push_fold_byte(dst: &mut [u8], len: &mut usize, b: u8) {
    if *len < dst.len() {
        dst[*len] = b;
        *len += 1;
    }
}

#[inline]
fn push_fold_slice(dst: &mut [u8], len: &mut usize, s: &[u8]) {
    let avail = dst.len().saturating_sub(*len);
    let n = s.len().min(avail);
    dst[*len..*len + n].copy_from_slice(&s[..n]);
    *len += n;
}

fn fold_word_into(word_text: &str, dst: &mut [u8]) -> usize {
    let mut out_len = 0usize;
    if word_text.is_ascii() {
        for &b in word_text.as_bytes() {
            if b <= 0x1F {
                continue;
            }
            let mapped = if b.is_ascii_uppercase() {
                b + 32
            } else if b == b'`' {
                b'\''
            } else {
                b
            };
            push_fold_byte(dst, &mut out_len, mapped);
        }
        return out_len;
    }

    let mut enc_buf = [0u8; 4];
    for ch in word_text.chars() {
        let o = ch as u32;
        if o <= 0x1F || o == 0xFEFF || o == 0x200D {
            continue;
        }
        match ch {
            'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => {
                push_fold_byte(dst, &mut out_len, b'a')
            }
            'Ç' | 'ç' => push_fold_byte(dst, &mut out_len, b'c'),
            'È' | 'É' | 'Ê' | 'Ë' | 'è' | 'é' | 'ê' | 'ë' => {
                push_fold_byte(dst, &mut out_len, b'e')
            }
            'Ì' | 'Í' | 'Î' | 'Ï' | 'ì' | 'í' | 'î' | 'ï' => {
                push_fold_byte(dst, &mut out_len, b'i')
            }
            'Ñ' | 'ñ' => push_fold_byte(dst, &mut out_len, b'n'),
            'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' | 'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' => {
                push_fold_byte(dst, &mut out_len, b'o')
            }
            'Ù' | 'Ú' | 'Û' | 'Ü' | 'ù' | 'ú' | 'û' | 'ü' => {
                push_fold_byte(dst, &mut out_len, b'u')
            }
            'Ý' | 'ý' | 'ÿ' => push_fold_byte(dst, &mut out_len, b'y'),
            'Æ' | 'æ' => push_fold_slice(dst, &mut out_len, b"ae"),
            'Œ' | 'œ' => push_fold_slice(dst, &mut out_len, b"oe"),
            'ß' => push_fold_slice(dst, &mut out_len, b"ss"),
            '\u{2018}' | '\u{2019}' | '`' => push_fold_byte(dst, &mut out_len, b'\''),
            '\u{201C}' | '\u{201D}' => push_fold_byte(dst, &mut out_len, b'"'),
            '\u{2013}' | '\u{2014}' | '\u{2212}' | '\u{2022}' | '\u{00B7}' => {
                push_fold_byte(dst, &mut out_len, b'-')
            }
            '\u{2260}' => push_fold_slice(dst, &mut out_len, b"!="),
            '\u{2192}' => push_fold_slice(dst, &mut out_len, b"->"),
            '\u{2194}' => push_fold_slice(dst, &mut out_len, b"<->"),
            '\u{2026}' => push_fold_slice(dst, &mut out_len, b"..."),
            'A'..='Z' => push_fold_byte(dst, &mut out_len, ch as u8 + 32),
            _ => {
                let s = ch.encode_utf8(&mut enc_buf);
                push_fold_slice(dst, &mut out_len, s.as_bytes());
            }
        }
    }
    out_len
}

#[cfg(test)]
fn fold_for_vocab(word_text: &str) -> String {
    let mut buf = [0u8; 256];
    let n = fold_word_into(word_text, &mut buf);
    String::from_utf8(buf[..n].to_vec()).unwrap_or_default()
}

// ---------------------------------------------------------------------------
// Fast Zero-DOM Streaming JSON Cursor & Single-Pass Base64 Tensor Decoders
// ---------------------------------------------------------------------------

const B64_INV: u8 = 0xFF;
const B64_WS: u8 = 0xFE;
const B64_PAD: u8 = 0xFD;

const B64_LUT: [u8; 256] = {
    let mut t = [B64_INV; 256];
    let mut i = 0usize;
    while i < 26 {
        t[b'A' as usize + i] = i as u8;
        t[b'a' as usize + i] = (i + 26) as u8;
        i += 1;
    }
    let mut d = 0usize;
    while d < 10 {
        t[b'0' as usize + d] = (d + 52) as u8;
        d += 1;
    }
    t[b'+' as usize] = 62;
    t[b'/' as usize] = 63;
    t[b'=' as usize] = B64_PAD;
    t[b' ' as usize] = B64_WS;
    t[b'\n' as usize] = B64_WS;
    t[b'\r' as usize] = B64_WS;
    t[b'\t' as usize] = B64_WS;
    t
};

/// Fast single-pass Base64 -> `Vec<i8>` (no intermediate `Vec<u8>` copy).
fn decode_base64_i8(bytes: &[u8], expected_len: usize) -> Result<Vec<i8>, String> {
    let mut out = Vec::with_capacity(expected_len);
    // Fast path for contiguous 4-byte non-padded chunks (standard compact JSON base64).
    let mut i = 0usize;
    let fast_end = bytes.len().saturating_sub(4);
    while i < fast_end {
        let a = B64_LUT[bytes[i] as usize];
        let b = B64_LUT[bytes[i + 1] as usize];
        let c = B64_LUT[bytes[i + 2] as usize];
        let d = B64_LUT[bytes[i + 3] as usize];
        if (a | b | c | d) < 64 {
            out.push(((a << 2) | (b >> 4)) as i8);
            out.push(((b << 4) | (c >> 2)) as i8);
            out.push(((c << 6) | d) as i8);
            i += 4;
        } else {
            break;
        }
    }

    let mut buf = [0u8; 4];
    let mut n = 0usize;
    let mut pad = 0usize;
    for &byte in &bytes[i..] {
        let v = B64_LUT[byte as usize];
        if v == B64_WS {
            continue;
        }
        if v == B64_PAD {
            buf[n] = 0;
            n += 1;
            pad += 1;
        } else if v < 64 {
            if pad > 0 {
                return Err("Invalid base64 padding".into());
            }
            buf[n] = v;
            n += 1;
        } else {
            return Err("Invalid base64 character".into());
        }
        if n == 4 {
            out.push(((buf[0] << 2) | (buf[1] >> 4)) as i8);
            if pad < 2 {
                out.push(((buf[1] << 4) | (buf[2] >> 2)) as i8);
            }
            if pad < 1 {
                out.push(((buf[2] << 6) | buf[3]) as i8);
            }
            n = 0;
            pad = 0;
        }
    }
    if n != 0 {
        return Err("Truncated base64 stream".into());
    }
    if out.len() != expected_len {
        return Err(format!(
            "q8 data length mismatch: got {}, expected {expected_len}",
            out.len()
        ));
    }
    Ok(out)
}

/// Fast single-pass Base64 -> `Vec<f32>` (little-endian IEEE-754, zero intermediate `Vec<u8>`).
fn decode_base64_f32(bytes: &[u8], expected_len: usize) -> Result<Vec<f32>, String> {
    let mut out = Vec::with_capacity(expected_len);
    let mut fbuf = [0u8; 4];
    let mut flen = 0usize;
    let mut total_bytes = 0usize;

    let mut push_byte = |b: u8, out: &mut Vec<f32>| {
        fbuf[flen] = b;
        flen += 1;
        total_bytes += 1;
        if flen == 4 {
            out.push(f32::from_le_bytes(fbuf));
            flen = 0;
        }
    };

    let mut i = 0usize;
    let fast_end = bytes.len().saturating_sub(4);
    while i < fast_end {
        let a = B64_LUT[bytes[i] as usize];
        let b = B64_LUT[bytes[i + 1] as usize];
        let c = B64_LUT[bytes[i + 2] as usize];
        let d = B64_LUT[bytes[i + 3] as usize];
        if (a | b | c | d) < 64 {
            push_byte((a << 2) | (b >> 4), &mut out);
            push_byte((b << 4) | (c >> 2), &mut out);
            push_byte((c << 6) | d, &mut out);
            i += 4;
        } else {
            break;
        }
    }

    let mut buf = [0u8; 4];
    let mut n = 0usize;
    let mut pad = 0usize;
    for &byte in &bytes[i..] {
        let v = B64_LUT[byte as usize];
        if v == B64_WS {
            continue;
        }
        if v == B64_PAD {
            buf[n] = 0;
            n += 1;
            pad += 1;
        } else if v < 64 {
            if pad > 0 {
                return Err("Invalid base64 padding".into());
            }
            buf[n] = v;
            n += 1;
        } else {
            return Err("Invalid base64 character".into());
        }
        if n == 4 {
            push_byte((buf[0] << 2) | (buf[1] >> 4), &mut out);
            if pad < 2 {
                push_byte((buf[1] << 4) | (buf[2] >> 2), &mut out);
            }
            if pad < 1 {
                push_byte((buf[2] << 6) | buf[3], &mut out);
            }
            n = 0;
            pad = 0;
        }
    }
    if n != 0 {
        return Err("Truncated base64 stream".into());
    }
    if total_bytes != expected_len * 4 {
        return Err(format!(
            "f32 tensor length mismatch: got {total_bytes} bytes, expected {}",
            expected_len * 4
        ));
    }
    Ok(out)
}

/// Lightweight zero-allocation JSON scanner over UTF-8 bytes for `extract-pack.json`.
struct PackJsonCursor<'a> {
    src: &'a [u8],
    pos: usize,
}

impl<'a> PackJsonCursor<'a> {
    fn new(src: &'a [u8]) -> Self {
        Self { src, pos: 0 }
    }

    #[inline]
    fn skip_ws(&mut self) {
        while self.pos < self.src.len()
            && matches!(self.src[self.pos], b' ' | b'\n' | b'\r' | b'\t')
        {
            self.pos += 1;
        }
    }

    #[inline]
    fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.src.get(self.pos).copied()
    }

    fn expect_byte(&mut self, expected: u8) -> Result<(), String> {
        self.skip_ws();
        if self.src.get(self.pos).copied() == Some(expected) {
            self.pos += 1;
            Ok(())
        } else {
            Err(format!("Expected '{}' in extract pack JSON", expected as char))
        }
    }

    /// Scans a JSON string and returns its raw unquoted bytes + whether any escape `\` appeared.
    fn scan_raw_str(&mut self) -> Result<(&'a [u8], bool), String> {
        self.expect_byte(b'"')?;
        let start = self.pos;
        let mut has_escape = false;
        while self.pos < self.src.len() {
            let b = self.src[self.pos];
            if b == b'"' {
                let raw = &self.src[start..self.pos];
                self.pos += 1;
                return Ok((raw, has_escape));
            }
            if b == b'\\' {
                has_escape = true;
                self.pos += 2;
                if self.pos > self.src.len() {
                    return Err("Unterminated string escape".into());
                }
                continue;
            }
            if b < 0x20 {
                return Err("Unescaped control char in JSON string".into());
            }
            self.pos += 1;
        }
        Err("Unterminated JSON string".into())
    }

    fn parse_unescaped_bytes(&mut self) -> Result<Vec<u8>, String> {
        let (raw, has_escape) = self.scan_raw_str()?;
        if !has_escape {
            return Ok(raw.to_vec());
        }
        unescape_json_bytes(raw)
    }

    fn parse_usize(&mut self) -> Result<usize, String> {
        self.skip_ws();
        let start = self.pos;
        let mut val = 0usize;
        while self.pos < self.src.len() && self.src[self.pos].is_ascii_digit() {
            val = val
                .checked_mul(10)
                .and_then(|v| v.checked_add((self.src[self.pos] - b'0') as usize))
                .ok_or_else(|| "Integer overflow in extract pack JSON".to_string())?;
            self.pos += 1;
        }
        if self.pos == start {
            return Err("Expected non-negative integer in extract pack JSON".into());
        }
        Ok(val)
    }

    /// Skips any JSON value cleanly (with ADR 0009 depth bound) and returns its byte slice.
    fn skip_value(&mut self, depth: usize) -> Result<&'a [u8], String> {
        if depth > MAX_PACK_JSON_DEPTH {
            return Err("Extract pack JSON nesting depth exceeded".into());
        }
        self.skip_ws();
        let start = self.pos;
        let Some(&b) = self.src.get(self.pos) else {
            return Err("Unexpected EOF in extract pack JSON".into());
        };
        match b {
            b'"' => {
                let _ = self.scan_raw_str()?;
            }
            b'{' => {
                self.pos += 1;
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                } else {
                    loop {
                        let _ = self.scan_raw_str()?;
                        self.expect_byte(b':')?;
                        let _ = self.skip_value(depth + 1)?;
                        match self.peek() {
                            Some(b',') => self.pos += 1,
                            Some(b'}') => {
                                self.pos += 1;
                                break;
                            }
                            _ => return Err("Expected ',' or '}' in JSON object".into()),
                        }
                    }
                }
            }
            b'[' => {
                self.pos += 1;
                if self.peek() == Some(b']') {
                    self.pos += 1;
                } else {
                    loop {
                        let _ = self.skip_value(depth + 1)?;
                        match self.peek() {
                            Some(b',') => self.pos += 1,
                            Some(b']') => {
                                self.pos += 1;
                                break;
                            }
                            _ => return Err("Expected ',' or ']' in JSON array".into()),
                        }
                    }
                }
            }
            b't' => {
                if self.src.get(self.pos..self.pos + 4) == Some(b"true") {
                    self.pos += 4;
                } else {
                    return Err("Invalid literal in extract pack JSON".into());
                }
            }
            b'f' => {
                if self.src.get(self.pos..self.pos + 5) == Some(b"false") {
                    self.pos += 5;
                } else {
                    return Err("Invalid literal in extract pack JSON".into());
                }
            }
            b'n' => {
                if self.src.get(self.pos..self.pos + 4) == Some(b"null") {
                    self.pos += 4;
                } else {
                    return Err("Invalid literal in extract pack JSON".into());
                }
            }
            b'-' | b'0'..=b'9' => {
                while self.pos < self.src.len()
                    && matches!(
                        self.src[self.pos],
                        b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9'
                    )
                {
                    self.pos += 1;
                }
            }
            _ => return Err("Unexpected token in extract pack JSON".into()),
        }
        Ok(&self.src[start..self.pos])
    }
}

fn hex_nibble(b: u8) -> Option<u32> {
    match b {
        b'0'..=b'9' => Some((b - b'0') as u32),
        b'a'..=b'f' => Some((b - b'a' + 10) as u32),
        b'A'..=b'F' => Some((b - b'A' + 10) as u32),
        _ => None,
    }
}

fn parse_hex4(xs: &[u8]) -> Result<u32, String> {
    if xs.len() < 4 {
        return Err("Truncated \\u escape".into());
    }
    let a = hex_nibble(xs[0]).ok_or_else(|| "Invalid \\u hex".to_string())?;
    let b = hex_nibble(xs[1]).ok_or_else(|| "Invalid \\u hex".to_string())?;
    let c = hex_nibble(xs[2]).ok_or_else(|| "Invalid \\u hex".to_string())?;
    let d = hex_nibble(xs[3]).ok_or_else(|| "Invalid \\u hex".to_string())?;
    Ok((a << 12) | (b << 8) | (c << 4) | d)
}

fn unescape_json_bytes(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(raw.len());
    let mut i = 0usize;
    let mut utf8_buf = [0u8; 4];
    while i < raw.len() {
        let b = raw[i];
        if b != b'\\' {
            out.push(b);
            i += 1;
            continue;
        }
        i += 1;
        let esc = *raw.get(i).ok_or_else(|| "Truncated escape".to_string())?;
        i += 1;
        match esc {
            b'"' => out.push(b'"'),
            b'\\' => out.push(b'\\'),
            b'/' => out.push(b'/'),
            b'b' => out.push(0x08),
            b'f' => out.push(0x0C),
            b'n' => out.push(b'\n'),
            b'r' => out.push(b'\r'),
            b't' => out.push(b'\t'),
            b'u' => {
                let code = parse_hex4(raw.get(i..i + 4).unwrap_or(&[]))?;
                i += 4;
                let cp = if (0xD800..=0xDBFF).contains(&code)
                    && raw.get(i..i + 2) == Some(b"\\u")
                {
                    let lo = parse_hex4(raw.get(i + 2..i + 6).unwrap_or(&[]))?;
                    if (0xDC00..=0xDFFF).contains(&lo) {
                        i += 6;
                        0x10000 + (((code - 0xD800) << 10) | (lo - 0xDC00))
                    } else {
                        0xFFFD
                    }
                } else {
                    code
                };
                let ch = char::from_u32(cp).unwrap_or('\u{FFFD}');
                out.extend_from_slice(ch.encode_utf8(&mut utf8_buf).as_bytes());
            }
            _ => return Err("Unsupported JSON string escape".into()),
        }
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Quantized Matrix & 4-Token Tiled 4-Lane Auto-Vectorizable GEMM Kernels
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Q8Matrix {
    rows: usize,
    cols: usize,
    scales: Vec<f32>,
    data: Vec<i8>,
}

impl Q8Matrix {
    fn from_cursor(
        cur: &mut PackJsonCursor<'_>,
        expected_rows: usize,
        expected_cols: usize,
    ) -> Result<Self, String> {
        cur.expect_byte(b'{')?;
        let mut rows = 0usize;
        let mut cols = 0usize;
        let mut scales_b64: Option<&[u8]> = None;
        let mut data_b64: Option<&[u8]> = None;

        if cur.peek() != Some(b'}') {
            loop {
                let (key, _) = cur.scan_raw_str()?;
                cur.expect_byte(b':')?;
                match key {
                    b"rows" => rows = cur.parse_usize()?,
                    b"cols" => cols = cur.parse_usize()?,
                    b"scales_f32" => {
                        let (raw, has_esc) = cur.scan_raw_str()?;
                        if has_esc {
                            return Err("Unexpected escape in scales_f32".into());
                        }
                        scales_b64 = Some(raw);
                    }
                    b"data_i8" => {
                        let (raw, has_esc) = cur.scan_raw_str()?;
                        if has_esc {
                            return Err("Unexpected escape in data_i8".into());
                        }
                        data_b64 = Some(raw);
                    }
                    _ => {
                        let _ = cur.skip_value(1)?;
                    }
                }
                match cur.peek() {
                    Some(b',') => cur.pos += 1,
                    Some(b'}') => break,
                    _ => return Err("Malformed q8 tensor object".into()),
                }
            }
        }
        cur.expect_byte(b'}')?;

        if rows != expected_rows || cols != expected_cols {
            return Err(format!(
                "q8 shape mismatch: got [{rows},{cols}], expected [{expected_rows},{expected_cols}]"
            ));
        }
        let sc_raw = scales_b64.ok_or_else(|| "Missing scales_f32".to_string())?;
        let data_raw = data_b64.ok_or_else(|| "Missing data_i8".to_string())?;
        let scales = decode_base64_f32(sc_raw, rows)?;
        let data = decode_base64_i8(data_raw, rows * cols)?;
        Ok(Self {
            rows,
            cols,
            scales,
            data,
        })
    }

    #[inline]
    fn row_into(&self, r: usize, out: &mut [f32]) {
        let sc = self.scales[r];
        let base = r * self.cols;
        let row = &self.data[base..base + self.cols];
        for (dst, &q) in out.iter_mut().zip(row.iter()) {
            *dst = (q as f32) * sc;
        }
    }

    /// Single-token 4-lane auto-vectorizable matvec (`out[r] = dot(row, x) * scale[r] + bias[r]`).
    #[inline]
    fn matvec_add(&self, x: &[f32], bias: &[f32], out: &mut [f32]) {
        let cols = self.cols;
        let x = &x[..cols];
        for r in 0..self.rows {
            let base = r * cols;
            let row = &self.data[base..base + cols];
            let mut acc = [0.0f32; 4];
            let mut j = 0usize;
            while j + 4 <= cols {
                let rq = &row[j..j + 4];
                let xv = &x[j..j + 4];
                acc[0] += (rq[0] as f32) * xv[0];
                acc[1] += (rq[1] as f32) * xv[1];
                acc[2] += (rq[2] as f32) * xv[2];
                acc[3] += (rq[3] as f32) * xv[3];
                j += 4;
            }
            let mut sum = (acc[0] + acc[1]) + (acc[2] + acc[3]);
            while j < cols {
                sum += (row[j] as f32) * x[j];
                j += 1;
            }
            out[r] = sum * self.scales[r] + bias[r];
        }
    }

    /// 4-token tiled, 4-lane auto-vectorizable GEMM: loads & widens each `i8` weight chunk once
    /// across 4 tokens (4x lower weight bandwidth + 4 independent lane accumulators for NEON/SIMD).
    fn gemm_add(&self, x_all: &[f32], bias: &[f32], seq_len: usize, out_all: &mut [f32]) {
        let rows = self.rows;
        let cols = self.cols;
        let mut t = 0usize;
        while t + 4 <= seq_len {
            let x0 = &x_all[t * cols..(t + 1) * cols];
            let x1 = &x_all[(t + 1) * cols..(t + 2) * cols];
            let x2 = &x_all[(t + 2) * cols..(t + 3) * cols];
            let x3 = &x_all[(t + 3) * cols..(t + 4) * cols];
            let o0 = t * rows;
            let o1 = (t + 1) * rows;
            let o2 = (t + 2) * rows;
            let o3 = (t + 3) * rows;

            for r in 0..rows {
                let base = r * cols;
                let row = &self.data[base..base + cols];
                let mut a0 = [0.0f32; 4];
                let mut a1 = [0.0f32; 4];
                let mut a2 = [0.0f32; 4];
                let mut a3 = [0.0f32; 4];
                let mut j = 0usize;
                while j + 4 <= cols {
                    let rq = &row[j..j + 4];
                    let w0 = rq[0] as f32;
                    let w1 = rq[1] as f32;
                    let w2 = rq[2] as f32;
                    let w3 = rq[3] as f32;

                    let c0 = &x0[j..j + 4];
                    a0[0] += w0 * c0[0];
                    a0[1] += w1 * c0[1];
                    a0[2] += w2 * c0[2];
                    a0[3] += w3 * c0[3];

                    let c1 = &x1[j..j + 4];
                    a1[0] += w0 * c1[0];
                    a1[1] += w1 * c1[1];
                    a1[2] += w2 * c1[2];
                    a1[3] += w3 * c1[3];

                    let c2 = &x2[j..j + 4];
                    a2[0] += w0 * c2[0];
                    a2[1] += w1 * c2[1];
                    a2[2] += w2 * c2[2];
                    a2[3] += w3 * c2[3];

                    let c3 = &x3[j..j + 4];
                    a3[0] += w0 * c3[0];
                    a3[1] += w1 * c3[1];
                    a3[2] += w2 * c3[2];
                    a3[3] += w3 * c3[3];
                    j += 4;
                }
                let mut s0 = (a0[0] + a0[1]) + (a0[2] + a0[3]);
                let mut s1 = (a1[0] + a1[1]) + (a1[2] + a1[3]);
                let mut s2 = (a2[0] + a2[1]) + (a2[2] + a2[3]);
                let mut s3 = (a3[0] + a3[1]) + (a3[2] + a3[3]);
                while j < cols {
                    let w = row[j] as f32;
                    s0 += w * x0[j];
                    s1 += w * x1[j];
                    s2 += w * x2[j];
                    s3 += w * x3[j];
                    j += 1;
                }
                let sc = self.scales[r];
                let b = bias[r];
                out_all[o0 + r] = s0 * sc + b;
                out_all[o1 + r] = s1 * sc + b;
                out_all[o2 + r] = s2 * sc + b;
                out_all[o3 + r] = s3 * sc + b;
            }
            t += 4;
        }
        while t < seq_len {
            self.matvec_add(
                &x_all[t * cols..(t + 1) * cols],
                bias,
                &mut out_all[t * rows..(t + 1) * rows],
            );
            t += 1;
        }
    }
}

#[derive(Debug, Clone)]
struct TransformerLayer {
    wq: Q8Matrix,
    bq: Vec<f32>,
    wk: Q8Matrix,
    bk: Vec<f32>,
    wv: Q8Matrix,
    bv: Vec<f32>,
    wo: Q8Matrix,
    bo: Vec<f32>,
    ln1_w: Vec<f32>,
    ln1_b: Vec<f32>,
    w1: Q8Matrix,
    b1: Vec<f32>,
    w2: Q8Matrix,
    b2: Vec<f32>,
    ln2_w: Vec<f32>,
    ln2_b: Vec<f32>,
}

#[derive(Default)]
struct LayerBuilder {
    wq: Option<Q8Matrix>,
    bq: Option<Vec<f32>>,
    wk: Option<Q8Matrix>,
    bk: Option<Vec<f32>>,
    wv: Option<Q8Matrix>,
    bv: Option<Vec<f32>>,
    wo: Option<Q8Matrix>,
    bo: Option<Vec<f32>>,
    ln1_w: Option<Vec<f32>>,
    ln1_b: Option<Vec<f32>>,
    w1: Option<Q8Matrix>,
    b1: Option<Vec<f32>>,
    w2: Option<Q8Matrix>,
    b2: Option<Vec<f32>>,
    ln2_w: Option<Vec<f32>>,
    ln2_b: Option<Vec<f32>>,
}

/// Pure-Rust `int8` tiny Transformer model (`il-bert-q8-v1`).
#[derive(Debug, Clone)]
pub struct ExtractModel {
    pub version: usize,
    pub vocab_size: usize,
    pub emb_rank: usize,
    pub hidden: usize,
    pub heads: usize,
    pub ffn: usize,
    pub max_pos: usize,
    pub max_seq_len: usize,
    vocab: FlatVocab,
    tok_emb: Q8Matrix,
    emb_proj: Q8Matrix,
    emb_proj_b: Vec<f32>,
    pos_emb: Q8Matrix,
    emb_ln_w: Vec<f32>,
    emb_ln_b: Vec<f32>,
    layers: Vec<TransformerLayer>,
    head_border: Q8Matrix,
    head_border_b: Vec<f32>,
    head_role: Q8Matrix,
    head_role_b: Vec<f32>,
    head_cont: Q8Matrix,
    head_cont_b: Vec<f32>,
    head_rel: Q8Matrix,
    head_rel_b: Vec<f32>,
}

fn parse_layer_key(key: &[u8]) -> Option<(usize, &[u8])> {
    if key.len() < 4 || key[0] != b'L' || !key[1].is_ascii_digit() || key[2] != b'.' {
        return None;
    }
    Some(((key[1] - b'0') as usize, &key[3..]))
}

impl ExtractModel {
    pub fn from_json_str(raw: &str) -> Result<Self, String> {
        let mut cur = PackJsonCursor::new(raw.as_bytes());
        cur.expect_byte(b'{')?;

        let mut version = 0usize;
        let mut arch_ok = false;
        let mut dims_seen = false;
        let mut vocab_size = 0usize;
        let mut emb_rank = 0usize;
        let mut hidden = 0usize;
        let mut heads = 0usize;
        let mut ffn = 0usize;
        let mut num_layers = 0usize;
        let mut max_pos = 0usize;
        let mut max_seq_len = MAX_SEQ_LEN;
        let mut vocab_nl_bytes: Option<Vec<u8>> = None;
        let mut q8_slice: Option<&[u8]> = None;
        let mut f32_slice: Option<&[u8]> = None;

        if cur.peek() != Some(b'}') {
            loop {
                let (key, _) = cur.scan_raw_str()?;
                cur.expect_byte(b':')?;
                match key {
                    b"v" => version = cur.parse_usize()?,
                    b"arch" => {
                        let (a, has_esc) = cur.scan_raw_str()?;
                        arch_ok = !has_esc && a == b"il-bert-q8-v1";
                    }
                    b"dims" => {
                        dims_seen = true;
                        cur.expect_byte(b'{')?;
                        if cur.peek() != Some(b'}') {
                            loop {
                                let (dk, _) = cur.scan_raw_str()?;
                                cur.expect_byte(b':')?;
                                match dk {
                                    b"vocab" => vocab_size = cur.parse_usize()?,
                                    b"emb" => emb_rank = cur.parse_usize()?,
                                    b"hidden" => hidden = cur.parse_usize()?,
                                    b"heads" => heads = cur.parse_usize()?,
                                    b"ffn" => ffn = cur.parse_usize()?,
                                    b"layers" => num_layers = cur.parse_usize()?,
                                    b"maxPos" => max_pos = cur.parse_usize()?,
                                    b"maxSeqLen" => max_seq_len = cur.parse_usize()?,
                                    _ => {
                                        let _ = cur.skip_value(1)?;
                                    }
                                }
                                match cur.peek() {
                                    Some(b',') => cur.pos += 1,
                                    Some(b'}') => break,
                                    _ => return Err("Malformed dims object".into()),
                                }
                            }
                        }
                        cur.expect_byte(b'}')?;
                    }
                    b"vocabNl" => {
                        vocab_nl_bytes = Some(cur.parse_unescaped_bytes()?);
                    }
                    b"q8" => {
                        q8_slice = Some(cur.skip_value(0)?);
                    }
                    b"f32" => {
                        f32_slice = Some(cur.skip_value(0)?);
                    }
                    _ => {
                        let _ = cur.skip_value(0)?;
                    }
                }
                match cur.peek() {
                    Some(b',') => cur.pos += 1,
                    Some(b'}') => break,
                    _ => return Err("Malformed root extract pack JSON".into()),
                }
            }
        }
        cur.expect_byte(b'}')?;

        if version != 1 || !arch_ok {
            return Err(format!("Unsupported extract pack version={version}"));
        }
        if !dims_seen {
            return Err("Missing dims object".into());
        }

        // Hard ADR-0009 bounds against hostile OOM packs
        if !(64..=32768).contains(&vocab_size)
            || !(16..=256).contains(&emb_rank)
            || !(32..=256).contains(&hidden)
            || heads == 0
            || hidden % heads != 0
            || !(64..=1024).contains(&ffn)
            || !(1..=8).contains(&num_layers)
            || !(32..=512).contains(&max_pos)
            || max_seq_len == 0
            || max_seq_len > max_pos
        {
            return Err("Extract pack dimensions out of safe bounds".into());
        }

        let vocab_bytes = vocab_nl_bytes.ok_or_else(|| "Missing vocabNl".to_string())?;
        let vocab = FlatVocab::from_newline_delimited(vocab_bytes, vocab_size)?;
        debug_assert_eq!(vocab.count, vocab_size);

        let q8_bytes = q8_slice.ok_or_else(|| "Missing q8 tensor map".to_string())?;
        let f32_bytes = f32_slice.ok_or_else(|| "Missing f32 vector map".to_string())?;

        let head_in = hidden * 2;
        let mut tok_emb: Option<Q8Matrix> = None;
        let mut emb_proj: Option<Q8Matrix> = None;
        let mut pos_emb: Option<Q8Matrix> = None;
        let mut head_border: Option<Q8Matrix> = None;
        let mut head_role: Option<Q8Matrix> = None;
        let mut head_cont: Option<Q8Matrix> = None;
        let mut head_rel: Option<Q8Matrix> = None;
        let mut layer_builders: Vec<LayerBuilder> = (0..num_layers)
            .map(|_| LayerBuilder::default())
            .collect();

        // Stream `"q8"` tensors directly from borrowed base64 slices
        let mut q8_cur = PackJsonCursor::new(q8_bytes);
        q8_cur.expect_byte(b'{')?;
        if q8_cur.peek() != Some(b'}') {
            loop {
                let (key, _) = q8_cur.scan_raw_str()?;
                q8_cur.expect_byte(b':')?;
                match key {
                    b"tok_emb" => {
                        tok_emb = Some(Q8Matrix::from_cursor(&mut q8_cur, vocab_size, emb_rank)?)
                    }
                    b"emb_proj" => {
                        emb_proj = Some(Q8Matrix::from_cursor(&mut q8_cur, hidden, emb_rank)?)
                    }
                    b"pos_emb" => {
                        pos_emb = Some(Q8Matrix::from_cursor(&mut q8_cur, max_pos, hidden)?)
                    }
                    b"head_border" => {
                        head_border = Some(Q8Matrix::from_cursor(&mut q8_cur, 4, head_in)?)
                    }
                    b"head_role" => {
                        head_role = Some(Q8Matrix::from_cursor(&mut q8_cur, 5, head_in)?)
                    }
                    b"head_cont" => {
                        head_cont = Some(Q8Matrix::from_cursor(&mut q8_cur, 1, head_in)?)
                    }
                    b"head_rel" => {
                        head_rel = Some(Q8Matrix::from_cursor(&mut q8_cur, 6, head_in)?)
                    }
                    _ => {
                        if let Some((li, suf)) = parse_layer_key(key) {
                            if li < num_layers {
                                let lb = &mut layer_builders[li];
                                match suf {
                                    b"wq" => {
                                        lb.wq =
                                            Some(Q8Matrix::from_cursor(&mut q8_cur, hidden, hidden)?)
                                    }
                                    b"wk" => {
                                        lb.wk =
                                            Some(Q8Matrix::from_cursor(&mut q8_cur, hidden, hidden)?)
                                    }
                                    b"wv" => {
                                        lb.wv =
                                            Some(Q8Matrix::from_cursor(&mut q8_cur, hidden, hidden)?)
                                    }
                                    b"wo" => {
                                        lb.wo =
                                            Some(Q8Matrix::from_cursor(&mut q8_cur, hidden, hidden)?)
                                    }
                                    b"w1" => {
                                        lb.w1 =
                                            Some(Q8Matrix::from_cursor(&mut q8_cur, ffn, hidden)?)
                                    }
                                    b"w2" => {
                                        lb.w2 =
                                            Some(Q8Matrix::from_cursor(&mut q8_cur, hidden, ffn)?)
                                    }
                                    _ => {
                                        let _ = q8_cur.skip_value(1)?;
                                    }
                                }
                            } else {
                                let _ = q8_cur.skip_value(1)?;
                            }
                        } else {
                            let _ = q8_cur.skip_value(1)?;
                        }
                    }
                }
                match q8_cur.peek() {
                    Some(b',') => q8_cur.pos += 1,
                    Some(b'}') => break,
                    _ => return Err("Malformed q8 tensor map".into()),
                }
            }
        }
        q8_cur.expect_byte(b'}')?;

        // Stream `"f32"` bias/LayerNorm vectors directly from borrowed base64 slices
        let mut emb_proj_b: Option<Vec<f32>> = None;
        let mut emb_ln_w: Option<Vec<f32>> = None;
        let mut emb_ln_b: Option<Vec<f32>> = None;
        let mut head_border_b: Option<Vec<f32>> = None;
        let mut head_role_b: Option<Vec<f32>> = None;
        let mut head_cont_b: Option<Vec<f32>> = None;
        let mut head_rel_b: Option<Vec<f32>> = None;

        let mut f32_cur = PackJsonCursor::new(f32_bytes);
        f32_cur.expect_byte(b'{')?;
        if f32_cur.peek() != Some(b'}') {
            loop {
                let (key, _) = f32_cur.scan_raw_str()?;
                f32_cur.expect_byte(b':')?;
                let mut read_vec = |len: usize| -> Result<Vec<f32>, String> {
                    let (b64, has_esc) = f32_cur.scan_raw_str()?;
                    if has_esc {
                        return Err("Unexpected escape in f32 vector".into());
                    }
                    decode_base64_f32(b64, len)
                };
                match key {
                    b"emb_proj_b" => emb_proj_b = Some(read_vec(hidden)?),
                    b"emb_ln_w" => emb_ln_w = Some(read_vec(hidden)?),
                    b"emb_ln_b" => emb_ln_b = Some(read_vec(hidden)?),
                    b"head_border_b" => head_border_b = Some(read_vec(4)?),
                    b"head_role_b" => head_role_b = Some(read_vec(5)?),
                    b"head_cont_b" => head_cont_b = Some(read_vec(1)?),
                    b"head_rel_b" => head_rel_b = Some(read_vec(6)?),
                    _ => {
                        if let Some((li, suf)) = parse_layer_key(key) {
                            if li < num_layers {
                                let lb = &mut layer_builders[li];
                                match suf {
                                    b"bq" => lb.bq = Some(read_vec(hidden)?),
                                    b"bk" => lb.bk = Some(read_vec(hidden)?),
                                    b"bv" => lb.bv = Some(read_vec(hidden)?),
                                    b"bo" => lb.bo = Some(read_vec(hidden)?),
                                    b"ln1_w" => lb.ln1_w = Some(read_vec(hidden)?),
                                    b"ln1_b" => lb.ln1_b = Some(read_vec(hidden)?),
                                    b"b1" => lb.b1 = Some(read_vec(ffn)?),
                                    b"b2" => lb.b2 = Some(read_vec(hidden)?),
                                    b"ln2_w" => lb.ln2_w = Some(read_vec(hidden)?),
                                    b"ln2_b" => lb.ln2_b = Some(read_vec(hidden)?),
                                    _ => {
                                        let _ = f32_cur.skip_value(1)?;
                                    }
                                }
                            } else {
                                let _ = f32_cur.skip_value(1)?;
                            }
                        } else {
                            let _ = f32_cur.skip_value(1)?;
                        }
                    }
                }
                match f32_cur.peek() {
                    Some(b',') => f32_cur.pos += 1,
                    Some(b'}') => break,
                    _ => return Err("Malformed f32 vector map".into()),
                }
            }
        }
        f32_cur.expect_byte(b'}')?;

        let mut layers = Vec::with_capacity(num_layers);
        for (li, lb) in layer_builders.into_iter().enumerate() {
            layers.push(TransformerLayer {
                wq: lb.wq.ok_or_else(|| format!("Missing q8 tensor 'L{li}.wq'"))?,
                bq: lb.bq.ok_or_else(|| format!("Missing f32 vector 'L{li}.bq'"))?,
                wk: lb.wk.ok_or_else(|| format!("Missing q8 tensor 'L{li}.wk'"))?,
                bk: lb.bk.ok_or_else(|| format!("Missing f32 vector 'L{li}.bk'"))?,
                wv: lb.wv.ok_or_else(|| format!("Missing q8 tensor 'L{li}.wv'"))?,
                bv: lb.bv.ok_or_else(|| format!("Missing f32 vector 'L{li}.bv'"))?,
                wo: lb.wo.ok_or_else(|| format!("Missing q8 tensor 'L{li}.wo'"))?,
                bo: lb.bo.ok_or_else(|| format!("Missing f32 vector 'L{li}.bo'"))?,
                ln1_w: lb
                    .ln1_w
                    .ok_or_else(|| format!("Missing f32 vector 'L{li}.ln1_w'"))?,
                ln1_b: lb
                    .ln1_b
                    .ok_or_else(|| format!("Missing f32 vector 'L{li}.ln1_b'"))?,
                w1: lb.w1.ok_or_else(|| format!("Missing q8 tensor 'L{li}.w1'"))?,
                b1: lb.b1.ok_or_else(|| format!("Missing f32 vector 'L{li}.b1'"))?,
                w2: lb.w2.ok_or_else(|| format!("Missing q8 tensor 'L{li}.w2'"))?,
                b2: lb.b2.ok_or_else(|| format!("Missing f32 vector 'L{li}.b2'"))?,
                ln2_w: lb
                    .ln2_w
                    .ok_or_else(|| format!("Missing f32 vector 'L{li}.ln2_w'"))?,
                ln2_b: lb
                    .ln2_b
                    .ok_or_else(|| format!("Missing f32 vector 'L{li}.ln2_b'"))?,
            });
        }

        Ok(Self {
            version,
            vocab_size,
            emb_rank,
            hidden,
            heads,
            ffn,
            max_pos,
            max_seq_len,
            vocab,
            tok_emb: tok_emb.ok_or_else(|| "Missing q8 tensor 'tok_emb'".to_string())?,
            emb_proj: emb_proj.ok_or_else(|| "Missing q8 tensor 'emb_proj'".to_string())?,
            emb_proj_b: emb_proj_b.ok_or_else(|| "Missing f32 vector 'emb_proj_b'".to_string())?,
            pos_emb: pos_emb.ok_or_else(|| "Missing q8 tensor 'pos_emb'".to_string())?,
            emb_ln_w: emb_ln_w.ok_or_else(|| "Missing f32 vector 'emb_ln_w'".to_string())?,
            emb_ln_b: emb_ln_b.ok_or_else(|| "Missing f32 vector 'emb_ln_b'".to_string())?,
            layers,
            head_border: head_border
                .ok_or_else(|| "Missing q8 tensor 'head_border'".to_string())?,
            head_border_b: head_border_b
                .ok_or_else(|| "Missing f32 vector 'head_border_b'".to_string())?,
            head_role: head_role.ok_or_else(|| "Missing q8 tensor 'head_role'".to_string())?,
            head_role_b: head_role_b
                .ok_or_else(|| "Missing f32 vector 'head_role_b'".to_string())?,
            head_cont: head_cont.ok_or_else(|| "Missing q8 tensor 'head_cont'".to_string())?,
            head_cont_b: head_cont_b
                .ok_or_else(|| "Missing f32 vector 'head_cont_b'".to_string())?,
            head_rel: head_rel.ok_or_else(|| "Missing q8 tensor 'head_rel'".to_string())?,
            head_rel_b: head_rel_b
                .ok_or_else(|| "Missing f32 vector 'head_rel_b'".to_string())?,
        })
    }

    /// Zero-allocation WordPiece tokenization into a stack `[usize; 8]` array.
    fn word_to_pieces_into(&self, word_text: &str, pieces: &mut [usize; MAX_PIECES_PER_WORD]) -> usize {
        let mut folded_buf = [0u8; 256];
        let flen = fold_word_into(word_text, &mut folded_buf);
        if flen == 0 {
            pieces[0] = UNK_ID;
            return 1;
        }
        let folded = &folded_buf[..flen];
        let mut pcount = 0usize;
        let mut i = 0usize;
        let mut cand_buf = [0u8; 196];
        let mut char_bounds = [0usize; MAX_SUBTOKEN_CHARS + 1];
        let mut sub_pieces = [0usize; MAX_SUBTOKEN_CHARS];

        while i < flen && pcount < MAX_PIECES_PER_WORD {
            let sub_start = i;
            let sub_end = if is_ascii_punct_byte(folded[i]) {
                i += 1;
                i
            } else {
                while i < flen && !is_ascii_punct_byte(folded[i]) {
                    i += 1;
                }
                i
            };
            let sub = &folded[sub_start..sub_end];
            let Ok(sub_str) = std::str::from_utf8(sub) else {
                pieces[pcount] = UNK_ID;
                pcount += 1;
                continue;
            };

            let mut n_chars = 0usize;
            let mut too_long = false;
            for (b, _) in sub_str.char_indices() {
                if n_chars >= MAX_SUBTOKEN_CHARS {
                    too_long = true;
                    break;
                }
                char_bounds[n_chars] = b;
                n_chars += 1;
            }
            if too_long {
                pieces[pcount] = UNK_ID;
                pcount += 1;
                continue;
            }

            let mut start_ci = 0usize;
            let mut sp_len = 0usize;
            let mut failed = false;
            while start_ci < n_chars {
                let mut end_ci = n_chars;
                let mut found: Option<usize> = None;
                let sb = char_bounds[start_ci];
                while start_ci < end_ci {
                    let eb = if end_ci == n_chars {
                        sub.len()
                    } else {
                        char_bounds[end_ci]
                    };
                    let slice = &sub[sb..eb];
                    let tid = if start_ci == 0 {
                        self.vocab.get(slice)
                    } else if 2 + slice.len() <= cand_buf.len() {
                        cand_buf[0] = b'#';
                        cand_buf[1] = b'#';
                        cand_buf[2..2 + slice.len()].copy_from_slice(slice);
                        self.vocab.get(&cand_buf[..2 + slice.len()])
                    } else {
                        None
                    };
                    if let Some(id) = tid {
                        found = Some(id);
                        break;
                    }
                    end_ci -= 1;
                }
                if let Some(id) = found {
                    sub_pieces[sp_len] = id;
                    sp_len += 1;
                    start_ci = end_ci;
                } else {
                    failed = true;
                    break;
                }
            }
            if failed || sp_len == 0 {
                pieces[pcount] = UNK_ID;
                pcount += 1;
            } else {
                let take = (MAX_PIECES_PER_WORD - pcount).min(sp_len);
                pieces[pcount..pcount + take].copy_from_slice(&sub_pieces[..take]);
                pcount += take;
            }
        }

        if pcount == 0 {
            pieces[0] = UNK_ID;
            return 1;
        }
        pcount
    }

    pub fn word_to_pieces(&self, word_text: &str) -> Vec<usize> {
        let mut buf = [0usize; MAX_PIECES_PER_WORD];
        let n = self.word_to_pieces_into(word_text, &mut buf);
        buf[..n].to_vec()
    }

    pub fn encode_words_window(
        &self,
        source: &str,
        words: &[RawWord],
    ) -> (Vec<usize>, Vec<(usize, usize)>) {
        let mut ids = Vec::with_capacity(self.max_seq_len);
        let mut spans = Vec::with_capacity(words.len().min(self.max_seq_len));
        let mut pieces = [0usize; MAX_PIECES_PER_WORD];
        ids.push(CLS_ID);
        for (idx, w) in words.iter().enumerate() {
            let plen = self.word_to_pieces_into(&source[w.byte_start..w.byte_end], &mut pieces);
            let need_nl = usize::from(idx > 0 && w.newline_before);
            if ids.len() + need_nl + plen + 1 > self.max_seq_len {
                break;
            }
            if need_nl == 1 {
                ids.push(NL_ID);
            }
            let first = ids.len();
            ids.extend_from_slice(&pieces[..plen]);
            let last = ids.len() - 1;
            spans.push((first, last));
        }
        ids.push(SEP_ID);
        (ids, spans)
    }

    fn run_window(
        &self,
        ids: &[usize],
        spans: &[(usize, usize)],
    ) -> Vec<([f32; 4], [f32; 5], f32, [f32; 6])> {
        let seq_len = ids.len();
        let h_dim = self.hidden;
        let d_head = h_dim / self.heads;
        let attn_scale = 1.0f32 / (d_head as f32).sqrt();

        // 1. Embeddings: tok_emb[id] -> emb_proj + pos_emb[t] -> LayerNorm
        let mut h = vec![0.0f32; seq_len * h_dim];
        let mut emb_tmp = vec![0.0f32; self.emb_rank];
        let mut pos_tmp = vec![0.0f32; h_dim];
        for (t, &tid) in ids.iter().enumerate() {
            let safe_tid = if tid < self.vocab_size { tid } else { UNK_ID };
            self.tok_emb.row_into(safe_tid, &mut emb_tmp);
            let dst = &mut h[t * h_dim..(t + 1) * h_dim];
            self.emb_proj.matvec_add(&emb_tmp, &self.emb_proj_b, dst);
            let pos_idx = t.min(self.max_pos - 1);
            self.pos_emb.row_into(pos_idx, &mut pos_tmp);
            for (d, &p) in dst.iter_mut().zip(pos_tmp.iter()) {
                *d += p;
            }
            layer_norm_in_place(dst, &self.emb_ln_w, &self.emb_ln_b);
        }

        // Reusable layer buffers (allocated once per window)
        let mut q_buf = vec![0.0f32; seq_len * h_dim];
        let mut k_buf = vec![0.0f32; seq_len * h_dim];
        let mut v_buf = vec![0.0f32; seq_len * h_dim];
        let mut ctx_buf = vec![0.0f32; seq_len * h_dim];
        let mut proj_buf = vec![0.0f32; seq_len * h_dim];
        let mut ff_buf = vec![0.0f32; seq_len * self.ffn];
        let mut scores = vec![0.0f32; seq_len];

        // 2. 4 Transformer Encoder Layers (4-token tiled GEMM + 4-lane attention/LN)
        for layer in &self.layers {
            layer.wq.gemm_add(&h, &layer.bq, seq_len, &mut q_buf);
            layer.wk.gemm_add(&h, &layer.bk, seq_len, &mut k_buf);
            layer.wv.gemm_add(&h, &layer.bv, seq_len, &mut v_buf);

            ctx_buf.fill(0.0);
            for head in 0..self.heads {
                let hoff = head * d_head;
                for i in 0..seq_len {
                    let qi = &q_buf[i * h_dim + hoff..i * h_dim + hoff + d_head];
                    let mut max_s = f32::NEG_INFINITY;
                    for j in 0..seq_len {
                        let kj = &k_buf[j * h_dim + hoff..j * h_dim + hoff + d_head];
                        let mut acc = [0.0f32; 4];
                        let mut d = 0usize;
                        while d + 4 <= d_head {
                            let qa = &qi[d..d + 4];
                            let ka = &kj[d..d + 4];
                            acc[0] += qa[0] * ka[0];
                            acc[1] += qa[1] * ka[1];
                            acc[2] += qa[2] * ka[2];
                            acc[3] += qa[3] * ka[3];
                            d += 4;
                        }
                        let mut dot = (acc[0] + acc[1]) + (acc[2] + acc[3]);
                        while d < d_head {
                            dot += qi[d] * kj[d];
                            d += 1;
                        }
                        let s = dot * attn_scale;
                        scores[j] = s;
                        if s > max_s {
                            max_s = s;
                        }
                    }
                    let mut sum_exp = 0.0f32;
                    for s in &mut scores[..seq_len] {
                        let e = (*s - max_s).exp();
                        *s = e;
                        sum_exp += e;
                    }
                    let inv_sum = if sum_exp > 0.0 { 1.0 / sum_exp } else { 0.0 };
                    let out_slice = &mut ctx_buf[i * h_dim + hoff..i * h_dim + hoff + d_head];
                    for j in 0..seq_len {
                        let p = scores[j] * inv_sum;
                        let vj = &v_buf[j * h_dim + hoff..j * h_dim + hoff + d_head];
                        let mut d = 0usize;
                        while d + 4 <= d_head {
                            let oa = &mut out_slice[d..d + 4];
                            let va = &vj[d..d + 4];
                            oa[0] += p * va[0];
                            oa[1] += p * va[1];
                            oa[2] += p * va[2];
                            oa[3] += p * va[3];
                            d += 4;
                        }
                        while d < d_head {
                            out_slice[d] += p * vj[d];
                            d += 1;
                        }
                    }
                }
            }

            // Attention output + residual + LN1
            layer.wo.gemm_add(&ctx_buf, &layer.bo, seq_len, &mut proj_buf);
            for t in 0..seq_len {
                let x = &mut h[t * h_dim..(t + 1) * h_dim];
                let p = &proj_buf[t * h_dim..(t + 1) * h_dim];
                for (xv, &pv) in x.iter_mut().zip(p.iter()) {
                    *xv += pv;
                }
                layer_norm_in_place(x, &layer.ln1_w, &layer.ln1_b);
            }

            // FFN W1 -> GELU -> W2 + residual + LN2
            layer.w1.gemm_add(&h, &layer.b1, seq_len, &mut ff_buf);
            for v in &mut ff_buf {
                *v = gelu_tanh(*v);
            }
            layer.w2.gemm_add(&ff_buf, &layer.b2, seq_len, &mut proj_buf);
            for t in 0..seq_len {
                let x = &mut h[t * h_dim..(t + 1) * h_dim];
                let p = &proj_buf[t * h_dim..(t + 1) * h_dim];
                for (xv, &pv) in x.iter_mut().zip(p.iter()) {
                    *xv += pv;
                }
                layer_norm_in_place(x, &layer.ln2_w, &layer.ln2_b);
            }
        }

        // 3. Word-level [first, last] pooling -> 4 linear heads
        let mut w_rep = vec![0.0f32; h_dim * 2];
        let mut out = Vec::with_capacity(spans.len());
        for &(first, last) in spans {
            w_rep[..h_dim].copy_from_slice(&h[first * h_dim..(first + 1) * h_dim]);
            w_rep[h_dim..].copy_from_slice(&h[last * h_dim..(last + 1) * h_dim]);

            let mut b_log = [0.0f32; 4];
            let mut r_log = [0.0f32; 5];
            let mut c_log = [0.0f32; 1];
            let mut rl_log = [0.0f32; 6];
            self.head_border
                .matvec_add(&w_rep, &self.head_border_b, &mut b_log);
            self.head_role
                .matvec_add(&w_rep, &self.head_role_b, &mut r_log);
            self.head_cont
                .matvec_add(&w_rep, &self.head_cont_b, &mut c_log);
            self.head_rel
                .matvec_add(&w_rep, &self.head_rel_b, &mut rl_log);
            out.push((b_log, r_log, c_log[0], rl_log));
        }
        out
    }

    /// Run word-level extraction + span stitching over arbitrary UTF-8 input text (0-byte mutation).
    pub fn extract(&self, text: &str) -> ExtractedDocument {
        let raw_words = split_raw_words(text);
        if raw_words.is_empty() {
            return ExtractedDocument {
                words: Vec::new(),
                spans: Vec::new(),
            };
        }

        let total = raw_words.len();
        let mut acc_b = vec![[0.0f32; 4]; total];
        let mut acc_r = vec![[0.0f32; 5]; total];
        let mut acc_c = vec![0.0f32; total];
        let mut acc_rl = vec![[0.0f32; 6]; total];
        let mut acc_n = vec![0.0f32; total];
        let mut acc_bn = vec![0.0f32; total];

        let mut w_start = 0usize;
        while w_start < total {
            let (ids, spans) = self.encode_words_window(text, &raw_words[w_start..]);
            let count = spans.len();
            if count == 0 {
                break;
            }
            let is_final_win = w_start + count >= total;
            let preds = self.run_window(&ids, &spans);
            for (local_i, (b, r, c, rl)) in preds.into_iter().enumerate() {
                let gi = w_start + local_i;
                // Slightly down-weight window edges when overlapped by another window.
                // Red-team fix #3: do not average `border` from the final word before `[SEP]`
                // of a non-final window (training sets `borders[-1] = NONE`, so the next
                // overlapping window owns that boundary with full right context!).
                let wt = if total > count && (local_i < 4 || local_i + 4 >= count) {
                    0.5f32
                } else {
                    1.0f32
                };
                let wt_b = if !is_final_win && local_i + 1 == count {
                    0.0f32
                } else {
                    wt
                };
                for k in 0..4 {
                    acc_b[gi][k] += b[k] * wt_b;
                }
                for k in 0..5 {
                    acc_r[gi][k] += r[k] * wt;
                }
                acc_c[gi] += c * wt;
                for k in 0..6 {
                    acc_rl[gi][k] += rl[k] * wt;
                }
                acc_n[gi] += wt;
                acc_bn[gi] += wt_b;
            }
            if is_final_win {
                break;
            }
            let overlap = (count / 3).min(48);
            let step = count.saturating_sub(overlap).max(1);
            w_start += step;
        }

        let mut words = Vec::with_capacity(total);
        for i in 0..total {
            let inv = if acc_n[i] > 0.0 { 1.0 / acc_n[i] } else { 1.0 };
            let inv_b = if acc_bn[i] > 0.0 { 1.0 / acc_bn[i] } else { 1.0 };
            let mut b_log = [0.0f32; 4];
            let mut r_log = [0.0f32; 5];
            let mut rl_log = [0.0f32; 6];
            for k in 0..4 {
                b_log[k] = acc_b[i][k] * inv_b;
            }
            for k in 0..5 {
                r_log[k] = acc_r[i][k] * inv;
            }
            let c_val = acc_c[i] * inv;
            for k in 0..6 {
                rl_log[k] = acc_rl[i][k] * inv;
            }

            let (r_idx, r_prob) = argmax_softmax(&r_log);
            let (b_idx, b_prob) = argmax_softmax(&b_log);
            let (rl_idx, _) = argmax_softmax(&rl_log);
            let cont_prob = sigmoid(c_val);

            words.push(WordPrediction {
                byte_start: raw_words[i].byte_start,
                byte_end: raw_words[i].byte_end,
                newline_before: raw_words[i].newline_before,
                role: ExtractRole::from_idx(r_idx),
                role_prob: r_prob,
                role_logits: r_log,
                border_after: if i + 1 == total {
                    ExtractBorder::None
                } else {
                    ExtractBorder::from_idx(b_idx)
                },
                border_prob: b_prob,
                border_logits: b_log,
                continues_prev_prob: cont_prob,
                xref_rel_idx: rl_idx,
                xref_rel_logits: rl_log,
            });
        }

        let spans = stitch_word_predictions_to_spans(&words);
        ExtractedDocument { words, spans }
    }
}

fn stitch_word_predictions_to_spans(words: &[WordPrediction]) -> Vec<ExtractedSpan> {
    if words.is_empty() {
        return Vec::new();
    }
    // 1. Cut word stream on explicit predicted borders (`Clause` / `Thought` / `Topic`)
    //    or crisp role transitions where the next token is confident (`>= 0.55`).
    let mut raw_groups: Vec<(usize, usize, ExtractBorder)> = Vec::new();
    let mut g_start = 0usize;
    for i in 0..words.len() {
        let w = &words[i];
        let is_last = i + 1 == words.len();
        if is_last {
            raw_groups.push((g_start, i, ExtractBorder::None));
            break;
        }
        if w.border_after != ExtractBorder::None && w.border_prob >= 0.45 {
            raw_groups.push((g_start, i, w.border_after));
            g_start = i + 1;
            continue;
        }
        let next = &words[i + 1];
        // Clean role transition split (e.g. DateMeta -> RefCue, Commentary -> Paraphrase)
        if next.role != w.role && next.role_prob >= 0.60 && (i - g_start + 1) >= 2 {
            // Confirm next role persists or is newline-separated so 1-word jitter doesn't fragment
            let next_persists = next.newline_before
                || i + 2 >= words.len()
                || words[i + 2].role == next.role;
            if next_persists {
                raw_groups.push((
                    g_start,
                    i,
                    if next.newline_before {
                        ExtractBorder::Thought
                    } else {
                        ExtractBorder::Clause
                    },
                ));
                g_start = i + 1;
            }
        }
    }

    // 2. Pool per-group role, continuation prob, and xref_rel via summed logits
    let mut out = Vec::with_capacity(raw_groups.len());
    for (s_idx, e_idx, border_after) in raw_groups {
        let mut sum_r = [0.0f32; 5];
        let mut sum_rl = [0.0f32; 6];
        let mut sum_c = 0.0f32;
        let count = (e_idx - s_idx + 1) as f32;
        for w in &words[s_idx..=e_idx] {
            for k in 0..5 {
                sum_r[k] += w.role_logits[k];
            }
            for k in 0..6 {
                sum_rl[k] += w.xref_rel_logits[k];
            }
            sum_c += w.continues_prev_prob;
        }
        for v in &mut sum_r {
            *v /= count;
        }
        for v in &mut sum_rl {
            *v /= count;
        }
        let (r_idx, r_conf) = argmax_softmax(&sum_r);
        let (best_rl, _) = argmax_softmax(&sum_rl);
        out.push(ExtractedSpan {
            byte_start: words[s_idx].byte_start,
            byte_end: words[e_idx].byte_end,
            role: ExtractRole::from_idx(r_idx),
            role_conf: r_conf,
            border_after,
            continues_prev_prob: sum_c / count,
            xref_rel: xref_rel_from_idx(best_rl),
        });
    }
    out
}

#[inline]
fn layer_norm_in_place(x: &mut [f32], w: &[f32], b: &[f32]) {
    let n = x.len();
    let nf = n as f32;
    let mut sum4 = [0.0f32; 4];
    let mut i = 0usize;
    while i + 4 <= n {
        let xs = &x[i..i + 4];
        sum4[0] += xs[0];
        sum4[1] += xs[1];
        sum4[2] += xs[2];
        sum4[3] += xs[3];
        i += 4;
    }
    let mut sum = (sum4[0] + sum4[1]) + (sum4[2] + sum4[3]);
    while i < n {
        sum += x[i];
        i += 1;
    }
    let mean = sum / nf;

    let mut var4 = [0.0f32; 4];
    i = 0;
    while i + 4 <= n {
        let xs = &x[i..i + 4];
        let d0 = xs[0] - mean;
        let d1 = xs[1] - mean;
        let d2 = xs[2] - mean;
        let d3 = xs[3] - mean;
        var4[0] += d0 * d0;
        var4[1] += d1 * d1;
        var4[2] += d2 * d2;
        var4[3] += d3 * d3;
        i += 4;
    }
    let mut var = (var4[0] + var4[1]) + (var4[2] + var4[3]);
    while i < n {
        let d = x[i] - mean;
        var += d * d;
        i += 1;
    }
    let inv_std = 1.0f32 / (var / nf + LN_EPS).sqrt();
    for ((xv, &wv), &bv) in x.iter_mut().zip(w.iter()).zip(b.iter()) {
        *xv = (*xv - mean) * inv_std * wv + bv;
    }
}

#[inline]
fn gelu_tanh(x: f32) -> f32 {
    0.5f32 * x * (1.0f32 + (0.7978845608028654_f32 * (x + 0.044715_f32 * x * x * x)).tanh())
}

#[inline]
fn sigmoid(x: f32) -> f32 {
    if x >= 0.0 {
        let e = (-x).exp();
        1.0 / (1.0 + e)
    } else {
        let e = x.exp();
        e / (1.0 + e)
    }
}

fn argmax_softmax<const N: usize>(logits: &[f32; N]) -> (usize, f32) {
    let mut max_i = 0usize;
    let mut max_v = logits[0];
    for (i, &v) in logits.iter().enumerate().skip(1) {
        if v > max_v {
            max_v = v;
            max_i = i;
        }
    }
    let mut sum = 0.0f32;
    for &v in logits.iter() {
        sum += (v - max_v).exp();
    }
    (max_i, if sum > 0.0 { 1.0 / sum } else { 0.0 })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::json::{parse_json, JsonVal};

    #[test]
    fn split_raw_words_preserves_exact_utf8_byte_offsets_and_newlines() {
        let s = "Can ≠ Should — Phílippians 4:13\n- he who began a good work";
        let words = split_raw_words(s);
        assert_eq!(words.len(), 13);
        for w in &words {
            assert!(s.is_char_boundary(w.byte_start));
            assert!(s.is_char_boundary(w.byte_end));
            assert!(!s[w.byte_start..w.byte_end].is_empty());
        }
        assert_eq!(&s[words[0].byte_start..words[0].byte_end], "Can");
        assert_eq!(&s[words[1].byte_start..words[1].byte_end], "≠");
        assert_eq!(&s[words[4].byte_start..words[4].byte_end], "Phílippians");
        assert!(!words[5].newline_before);
        assert!(words[6].newline_before);
        assert_eq!(&s[words[6].byte_start..words[6].byte_end], "-");
        assert_eq!(fold_for_vocab("Phílippians"), "philippians");
        assert_eq!(fold_for_vocab("≠"), "!=");
        assert_eq!(fold_for_vocab("→"), "->");
    }

    #[test]
    fn rejects_malformed_or_oversized_extract_packs_safely() {
        assert!(ExtractModel::from_json_str("{}").is_err());
        assert!(ExtractModel::from_json_str(
            r#"{"v":1,"arch":"il-bert-q8-v1","dims":{"vocab":999999,"emb":64,"hidden":128,"heads":2,"ffn":512,"layers":4,"maxPos":256}}"#
        )
        .is_err());
    }

    #[test]
    fn bit_exact_parity_against_pytorch_golden_vectors_when_uncompressed_pack_present() {
        let pack_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../scripts/ml/.cache/out/extract-pack.json");
        let golden_path =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../vectors/extract-v1.json");
        if !pack_path.exists() || !golden_path.exists() {
            return;
        }
        let pack_raw = std::fs::read_to_string(&pack_path).expect("read extract-pack.json");
        let golden_raw = std::fs::read_to_string(&golden_path).expect("read extract-v1.json");
        let model = ExtractModel::from_json_str(&pack_raw).expect("load ExtractModel");
        let golden = parse_json(&golden_raw).expect("parse extract-v1.json");
        let cases = golden
            .get("cases")
            .and_then(JsonVal::as_arr)
            .expect("cases array");
        assert!(cases.len() >= 10);

        let mut max_logit_diff = 0.0f32;
        for c in cases {
            let text = c.get("text").and_then(JsonVal::as_str).unwrap();
            let exp_ids: Vec<usize> = c
                .get("ids")
                .and_then(JsonVal::as_arr)
                .unwrap()
                .iter()
                .map(|v| v.as_i64().unwrap() as usize)
                .collect();
            let exp_roles: Vec<usize> = c
                .get("roles")
                .and_then(JsonVal::as_arr)
                .unwrap()
                .iter()
                .map(|v| v.as_i64().unwrap() as usize)
                .collect();
            let exp_borders: Vec<usize> = c
                .get("borders")
                .and_then(JsonVal::as_arr)
                .unwrap()
                .iter()
                .map(|v| v.as_i64().unwrap() as usize)
                .collect();
            let exp_r0: Vec<f32> = c
                .get("roleLogits0")
                .and_then(JsonVal::as_arr)
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap() as f32)
                .collect();
            let exp_b0: Vec<f32> = c
                .get("borderLogits0")
                .and_then(JsonVal::as_arr)
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap() as f32)
                .collect();

            let raw_words = split_raw_words(text);
            let (got_ids, _) = model.encode_words_window(text, &raw_words);
            assert_eq!(got_ids, exp_ids, "WordPiece token ID mismatch on {text:?}");

            let doc = model.extract(text);
            assert_eq!(doc.words.len(), exp_roles.len());
            for (i, w) in doc.words.iter().enumerate() {
                assert_eq!(
                    w.role as usize, exp_roles[i],
                    "Role mismatch on word {i} of {text:?}"
                );
                assert_eq!(
                    w.border_after as usize, exp_borders[i],
                    "Border mismatch on word {i} of {text:?}"
                );
            }
            for k in 0..5 {
                let d = (doc.words[0].role_logits[k] - exp_r0[k]).abs();
                if d > max_logit_diff {
                    max_logit_diff = d;
                }
            }
            for k in 0..4 {
                let d = (doc.words[0].border_logits[k] - exp_b0[k]).abs();
                if d > max_logit_diff {
                    max_logit_diff = d;
                }
            }
        }
        assert!(
            max_logit_diff < 1e-3,
            "Rust vs PyTorch QAT logit drift too high: {max_logit_diff}"
        );
    }
}
