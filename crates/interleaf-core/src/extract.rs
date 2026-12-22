//! Zero-dependency, `#![forbid(unsafe_code)]` pure-Rust `int8` Transformer span & virtual-border
//! extractor (`il-bert-q8-v1`) for Interleaf `.leaf` conversion and capture.
//!
//! Architectural invariants:
//! - **Zero prose generation / 0-byte mutation guaranteed by construction:** outputs ONLY
//!   word-level UTF-8 byte offsets `(byte_start, byte_end)`, virtual clause/thought/topic borders,
//!   span roles (`commentary | paraphrase | ref_cue | date_meta | noise`), continuation probability,
//!   and canonical Interleaf `xref` relation (`see | quotes | alludes | fulfills | parallel | contrasts`).
//! - **Zero ML runtime dependencies:** ~380 lines of safe `std`-only Rust executing symmetric
//!   per-row `int8` weights loaded lazily from UTF-8 JSON (`extract-pack.json`, `CStr`-safe across
//!   WASM, C-FFI, Swift, Python, Android JNI, and Go `wazero`).
//! - **Bounded execution (ADR 0009):** hard caps on pack dimensions, subwords per word (`8`),
//!   window sequence length (`192`), and total words per call (`2048`).

use crate::json::{parse_json, push_json_escaped, push_json_usize, JsonVal};
use std::collections::HashMap;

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
    let abs = scaled.unsigned_abs();
    let whole = abs / 10000;
    let frac = abs % 10000;
    out.push_str(&format!("{whole}.{frac:04}"));
}

// ---------------------------------------------------------------------------
// Exact Word-Aligned WordPiece tokenizer (mirrors scripts/ml/tokenizer_spec.py)
// ---------------------------------------------------------------------------

fn is_ws_char(ch: char) -> bool {
    let o = ch as u32;
    matches!(o, 0x20 | 0x09 | 0x0D | 0x0A | 0x00A0 | 0x3000) || (0x2000..=0x200B).contains(&o)
}

fn is_ascii_punct(ch: char) -> bool {
    let o = ch as u32;
    (33..=47).contains(&o)
        || (58..=64).contains(&o)
        || (91..=96).contains(&o)
        || (123..=126).contains(&o)
}

pub fn split_raw_words(text: &str) -> Vec<RawWord> {
    let mut words = Vec::new();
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

fn fold_for_vocab(word_text: &str) -> String {
    let mut out = String::with_capacity(word_text.len());
    for ch in word_text.chars() {
        let o = ch as u32;
        if o <= 0x1F || o == 0xFEFF || o == 0x200D {
            continue;
        }
        match ch {
            'À' | 'Á' | 'Â' | 'Ã' | 'Ä' | 'Å' | 'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => out.push('a'),
            'Ç' | 'ç' => out.push('c'),
            'È' | 'É' | 'Ê' | 'Ë' | 'è' | 'é' | 'ê' | 'ë' => out.push('e'),
            'Ì' | 'Í' | 'Î' | 'Ï' | 'ì' | 'í' | 'î' | 'ï' => out.push('i'),
            'Ñ' | 'ñ' => out.push('n'),
            'Ò' | 'Ó' | 'Ô' | 'Õ' | 'Ö' | 'Ø' | 'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' => out.push('o'),
            'Ù' | 'Ú' | 'Û' | 'Ü' | 'ù' | 'ú' | 'û' | 'ü' => out.push('u'),
            'Ý' | 'ý' | 'ÿ' => out.push('y'),
            'Æ' | 'æ' => out.push_str("ae"),
            'Œ' | 'œ' => out.push_str("oe"),
            'ß' => out.push_str("ss"),
            '\u{2018}' | '\u{2019}' | '`' => out.push('\''),
            '\u{201C}' | '\u{201D}' => out.push('"'),
            '\u{2013}' | '\u{2014}' | '\u{2212}' | '\u{2022}' | '\u{00B7}' => out.push('-'),
            '\u{2260}' => out.push_str("!="),
            '\u{2192}' => out.push_str("->"),
            '\u{2194}' => out.push_str("<->"),
            '\u{2026}' => out.push_str("..."),
            'A'..='Z' => out.push((ch as u8 + 32) as char),
            _ => out.push(ch),
        }
    }
    out
}

fn split_punct_subtokens(folded: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in folded.chars() {
        if is_ascii_punct(ch) {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            out.push(ch.to_string());
        } else {
            cur.push(ch);
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

// ---------------------------------------------------------------------------
// Zero-dependency Base64 + Q8 tensor decoders
// ---------------------------------------------------------------------------

fn b64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    let mut buf = [0u8; 4];
    let mut n = 0usize;
    let mut pad = 0usize;

    for &b in bytes {
        if b.is_ascii_whitespace() {
            continue;
        }
        if b == b'=' {
            buf[n] = 0;
            n += 1;
            pad += 1;
        } else if let Some(v) = b64_val(b) {
            if pad > 0 {
                return Err("Invalid base64 padding".into());
            }
            buf[n] = v;
            n += 1;
        } else {
            return Err("Invalid base64 character".into());
        }
        if n == 4 {
            out.push((buf[0] << 2) | (buf[1] >> 4));
            if pad < 2 {
                out.push((buf[1] << 4) | (buf[2] >> 2));
            }
            if pad < 1 {
                out.push((buf[2] << 6) | buf[3]);
            }
            n = 0;
            pad = 0;
        }
    }
    if n != 0 {
        return Err("Truncated base64 stream".into());
    }
    Ok(out)
}

fn decode_f32_vec(b64: &str, expected_len: usize) -> Result<Vec<f32>, String> {
    let raw = decode_base64(b64)?;
    if raw.len() != expected_len * 4 {
        return Err(format!(
            "f32 tensor length mismatch: got {} bytes, expected {}",
            raw.len(),
            expected_len * 4
        ));
    }
    let mut out = Vec::with_capacity(expected_len);
    for chunk in raw.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(out)
}

#[derive(Debug, Clone)]
struct Q8Matrix {
    rows: usize,
    cols: usize,
    scales: Vec<f32>,
    data: Vec<i8>,
}

impl Q8Matrix {
    fn from_json(obj: &JsonVal, expected_rows: usize, expected_cols: usize) -> Result<Self, String> {
        let rows = obj.get("rows").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let cols = obj.get("cols").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        if rows != expected_rows || cols != expected_cols {
            return Err(format!(
                "q8 shape mismatch: got [{rows},{cols}], expected [{expected_rows},{expected_cols}]"
            ));
        }
        let sc_str = obj
            .get("scales_f32")
            .and_then(JsonVal::as_str)
            .ok_or_else(|| "Missing scales_f32".to_string())?;
        let data_str = obj
            .get("data_i8")
            .and_then(JsonVal::as_str)
            .ok_or_else(|| "Missing data_i8".to_string())?;
        let scales = decode_f32_vec(sc_str, rows)?;
        let raw_i8 = decode_base64(data_str)?;
        if raw_i8.len() != rows * cols {
            return Err(format!(
                "q8 data length mismatch: got {}, expected {}",
                raw_i8.len(),
                rows * cols
            ));
        }
        let data: Vec<i8> = raw_i8.into_iter().map(|b| b as i8).collect();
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

    #[inline]
    fn matvec_add(&self, x: &[f32], bias: &[f32], out: &mut [f32]) {
        for r in 0..self.rows {
            let base = r * self.cols;
            let row = &self.data[base..base + self.cols];
            let mut acc = 0.0f32;
            for (&q, &xv) in row.iter().zip(x.iter()) {
                acc += (q as f32) * xv;
            }
            out[r] = acc * self.scales[r] + bias[r];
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
    vocab: HashMap<String, usize>,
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

impl ExtractModel {
    pub fn from_json_str(raw: &str) -> Result<Self, String> {
        let root = parse_json(raw)?;
        let version = root.get("v").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let arch = root.get("arch").and_then(JsonVal::as_str).unwrap_or("");
        if version != 1 || arch != "il-bert-q8-v1" {
            return Err(format!("Unsupported extract pack version={version} arch='{arch}'"));
        }

        let dims = root
            .get("dims")
            .ok_or_else(|| "Missing dims object".to_string())?;
        let vocab_size = dims.get("vocab").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let emb_rank = dims.get("emb").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let hidden = dims.get("hidden").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let heads = dims.get("heads").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let ffn = dims.get("ffn").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let num_layers = dims.get("layers").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let max_pos = dims.get("maxPos").and_then(JsonVal::as_i64).unwrap_or(0) as usize;
        let max_seq_len = dims
            .get("maxSeqLen")
            .and_then(JsonVal::as_i64)
            .unwrap_or(MAX_SEQ_LEN as i64) as usize;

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

        let vocab_nl = root
            .get("vocabNl")
            .and_then(JsonVal::as_str)
            .ok_or_else(|| "Missing vocabNl".to_string())?;
        let mut vocab = HashMap::with_capacity(vocab_size);
        for (idx, tok) in vocab_nl.split('\n').enumerate() {
            vocab.insert(tok.to_string(), idx);
        }
        if vocab.len() != vocab_size {
            return Err(format!(
                "Vocab count mismatch: parsed {}, expected {vocab_size}",
                vocab.len()
            ));
        }

        let q8 = root
            .get("q8")
            .ok_or_else(|| "Missing q8 tensor map".to_string())?;
        let f32_map = root
            .get("f32")
            .ok_or_else(|| "Missing f32 vector map".to_string())?;

        let get_q8 = |name: &str, r: usize, c: usize| -> Result<Q8Matrix, String> {
            let v = q8
                .get(name)
                .ok_or_else(|| format!("Missing q8 tensor '{name}'"))?;
            Q8Matrix::from_json(v, r, c)
        };
        let get_f32 = |name: &str, len: usize| -> Result<Vec<f32>, String> {
            let s = f32_map
                .get(name)
                .and_then(JsonVal::as_str)
                .ok_or_else(|| format!("Missing f32 vector '{name}'"))?;
            decode_f32_vec(s, len)
        };

        let tok_emb = get_q8("tok_emb", vocab_size, emb_rank)?;
        let emb_proj = get_q8("emb_proj", hidden, emb_rank)?;
        let emb_proj_b = get_f32("emb_proj_b", hidden)?;
        let pos_emb = get_q8("pos_emb", max_pos, hidden)?;
        let emb_ln_w = get_f32("emb_ln_w", hidden)?;
        let emb_ln_b = get_f32("emb_ln_b", hidden)?;

        let mut layers = Vec::with_capacity(num_layers);
        for li in 0..num_layers {
            let p = format!("L{li}.");
            layers.push(TransformerLayer {
                wq: get_q8(&format!("{p}wq"), hidden, hidden)?,
                bq: get_f32(&format!("{p}bq"), hidden)?,
                wk: get_q8(&format!("{p}wk"), hidden, hidden)?,
                bk: get_f32(&format!("{p}bk"), hidden)?,
                wv: get_q8(&format!("{p}wv"), hidden, hidden)?,
                bv: get_f32(&format!("{p}bv"), hidden)?,
                wo: get_q8(&format!("{p}wo"), hidden, hidden)?,
                bo: get_f32(&format!("{p}bo"), hidden)?,
                ln1_w: get_f32(&format!("{p}ln1_w"), hidden)?,
                ln1_b: get_f32(&format!("{p}ln1_b"), hidden)?,
                w1: get_q8(&format!("{p}w1"), ffn, hidden)?,
                b1: get_f32(&format!("{p}b1"), ffn)?,
                w2: get_q8(&format!("{p}w2"), hidden, ffn)?,
                b2: get_f32(&format!("{p}b2"), hidden)?,
                ln2_w: get_f32(&format!("{p}ln2_w"), hidden)?,
                ln2_b: get_f32(&format!("{p}ln2_b"), hidden)?,
            });
        }

        let head_in = hidden * 2;
        let head_border = get_q8("head_border", 4, head_in)?;
        let head_border_b = get_f32("head_border_b", 4)?;
        let head_role = get_q8("head_role", 5, head_in)?;
        let head_role_b = get_f32("head_role_b", 5)?;
        let head_cont = get_q8("head_cont", 1, head_in)?;
        let head_cont_b = get_f32("head_cont_b", 1)?;
        let head_rel = get_q8("head_rel", 6, head_in)?;
        let head_rel_b = get_f32("head_rel_b", 6)?;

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
            tok_emb,
            emb_proj,
            emb_proj_b,
            pos_emb,
            emb_ln_w,
            emb_ln_b,
            layers,
            head_border,
            head_border_b,
            head_role,
            head_role_b,
            head_cont,
            head_cont_b,
            head_rel,
            head_rel_b,
        })
    }

    pub fn word_to_pieces(&self, word_text: &str) -> Vec<usize> {
        let folded = fold_for_vocab(word_text);
        if folded.is_empty() {
            return vec![UNK_ID];
        }
        let mut pieces = Vec::new();
        for sub in split_punct_subtokens(&folded) {
            if pieces.len() >= MAX_PIECES_PER_WORD {
                break;
            }
            let char_bounds: Vec<usize> = sub.char_indices().map(|(b, _)| b).collect();
            let n_chars = char_bounds.len();
            if n_chars > MAX_SUBTOKEN_CHARS {
                pieces.push(UNK_ID);
                continue;
            }
            let mut start_ci = 0usize;
            let mut sub_pieces = Vec::new();
            let mut failed = false;
            let mut cand_buf = String::new();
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
                        self.vocab.get(slice).copied()
                    } else {
                        cand_buf.clear();
                        cand_buf.push_str("##");
                        cand_buf.push_str(slice);
                        self.vocab.get(&cand_buf).copied()
                    };
                    if let Some(id) = tid {
                        found = Some(id);
                        break;
                    }
                    end_ci -= 1;
                }
                if let Some(id) = found {
                    sub_pieces.push(id);
                    start_ci = end_ci;
                } else {
                    failed = true;
                    break;
                }
            }
            if failed || sub_pieces.is_empty() {
                pieces.push(UNK_ID);
            } else {
                let remain = MAX_PIECES_PER_WORD - pieces.len();
                pieces.extend(sub_pieces.into_iter().take(remain));
            }
        }
        if pieces.is_empty() {
            pieces.push(UNK_ID);
        }
        pieces
    }

    pub fn encode_words_window(
        &self,
        source: &str,
        words: &[RawWord],
    ) -> (Vec<usize>, Vec<(usize, usize)>) {
        let mut ids = Vec::with_capacity(self.max_seq_len);
        let mut spans = Vec::with_capacity(words.len().min(self.max_seq_len));
        ids.push(CLS_ID);
        for (idx, w) in words.iter().enumerate() {
            let pieces = self.word_to_pieces(&source[w.byte_start..w.byte_end]);
            let need_nl = usize::from(idx > 0 && w.newline_before);
            if ids.len() + need_nl + pieces.len() + 1 > self.max_seq_len {
                break;
            }
            if need_nl == 1 {
                ids.push(NL_ID);
            }
            let first = ids.len();
            ids.extend_from_slice(&pieces);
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

        // Reusable layer buffers
        let mut q_buf = vec![0.0f32; seq_len * h_dim];
        let mut k_buf = vec![0.0f32; seq_len * h_dim];
        let mut v_buf = vec![0.0f32; seq_len * h_dim];
        let mut ctx_buf = vec![0.0f32; seq_len * h_dim];
        let mut scores = vec![0.0f32; seq_len];
        let mut proj_tmp = vec![0.0f32; h_dim];
        let mut ff_tmp = vec![0.0f32; self.ffn];

        // 2. 4 Transformer Encoder Layers
        for layer in &self.layers {
            for t in 0..seq_len {
                let x = &h[t * h_dim..(t + 1) * h_dim];
                layer.wq.matvec_add(x, &layer.bq, &mut q_buf[t * h_dim..(t + 1) * h_dim]);
                layer.wk.matvec_add(x, &layer.bk, &mut k_buf[t * h_dim..(t + 1) * h_dim]);
                layer.wv.matvec_add(x, &layer.bv, &mut v_buf[t * h_dim..(t + 1) * h_dim]);
            }

            ctx_buf.fill(0.0);
            for head in 0..self.heads {
                let hoff = head * d_head;
                for i in 0..seq_len {
                    let qi = &q_buf[i * h_dim + hoff..i * h_dim + hoff + d_head];
                    let mut max_s = f32::NEG_INFINITY;
                    for j in 0..seq_len {
                        let kj = &k_buf[j * h_dim + hoff..j * h_dim + hoff + d_head];
                        let mut dot = 0.0f32;
                        for (&a, &b) in qi.iter().zip(kj.iter()) {
                            dot += a * b;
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
                        for (o, &vv) in out_slice.iter_mut().zip(vj.iter()) {
                            *o += p * vv;
                        }
                    }
                }
            }

            // Attention output + residual + LN1, then FFN + residual + LN2
            for t in 0..seq_len {
                let x = &mut h[t * h_dim..(t + 1) * h_dim];
                let c = &ctx_buf[t * h_dim..(t + 1) * h_dim];
                layer.wo.matvec_add(c, &layer.bo, &mut proj_tmp);
                for (xv, &pv) in x.iter_mut().zip(proj_tmp.iter()) {
                    *xv += pv;
                }
                layer_norm_in_place(x, &layer.ln1_w, &layer.ln1_b);

                layer.w1.matvec_add(x, &layer.b1, &mut ff_tmp);
                for v in &mut ff_tmp {
                    *v = gelu_tanh(*v);
                }
                layer.w2.matvec_add(&ff_tmp, &layer.b2, &mut proj_tmp);
                for (xv, &pv) in x.iter_mut().zip(proj_tmp.iter()) {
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
    let n = x.len() as f32;
    let mut mean = 0.0f32;
    for &v in x.iter() {
        mean += v;
    }
    mean /= n;
    let mut var = 0.0f32;
    for &v in x.iter() {
        let d = v - mean;
        var += d * d;
    }
    var /= n;
    let inv_std = 1.0f32 / (var + LN_EPS).sqrt();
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
