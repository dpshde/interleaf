//! Minimal zero-dependency JSON parser shared by core conformance tests and consumable bridges.

#[derive(Debug, Clone)]
pub enum JsonVal {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<JsonVal>),
    Obj(Vec<(String, JsonVal)>),
}

impl JsonVal {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsonVal::Str(s) => Some(s.as_str()),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            JsonVal::Bool(b) => Some(*b),
            _ => None,
        }
    }
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            JsonVal::Num(n) => Some(*n),
            _ => None,
        }
    }
    pub fn as_i64(&self) -> Option<i64> {
        self.as_f64().map(|n| n as i64)
    }
    pub fn as_arr(&self) -> Option<&[JsonVal]> {
        match self {
            JsonVal::Arr(a) => Some(a.as_slice()),
            _ => None,
        }
    }
    pub fn as_obj(&self) -> Option<&[(String, JsonVal)]> {
        match self {
            JsonVal::Obj(entries) => Some(entries.as_slice()),
            _ => None,
        }
    }
    pub fn get(&self, key: &str) -> Option<&JsonVal> {
        match self {
            JsonVal::Obj(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }
}

pub fn parse_json(s: &str) -> Result<JsonVal, String> {
    JsonParser::new(s).parse_val()
}

const MAX_JSON_DEPTH: usize = 128;

struct JsonParser<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
    depth: usize,
}

impl<'a> JsonParser<'a> {
    fn new(s: &'a str) -> Self {
        Self { src: s, bytes: s.as_bytes(), pos: 0, depth: 0 }
    }
    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }
    fn parse_val(&mut self) -> Result<JsonVal, String> {
        self.skip_ws();
        match self.peek() {
            Some(b'"') => self.parse_str().map(JsonVal::Str),
            Some(b'[') => self.parse_arr(),
            Some(b'{') => self.parse_obj(),
            Some(b't') => self.expect_lit(b"true").map(|_| JsonVal::Bool(true)),
            Some(b'f') => self.expect_lit(b"false").map(|_| JsonVal::Bool(false)),
            Some(b'n') => self.expect_lit(b"null").map(|_| JsonVal::Null),
            Some(b'-') | Some(b'0'..=b'9') => self.parse_num(),
            Some(c) => Err(format!("Unexpected byte '{}' at {}", c as char, self.pos)),
            None => Err("Unexpected end of JSON".into()),
        }
    }
    fn expect_lit(&mut self, lit: &[u8]) -> Result<(), String> {
        if self.bytes[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(())
        } else {
            Err(format!("Invalid literal at {}", self.pos))
        }
    }
    fn parse_hex4(&mut self) -> Result<u32, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("Truncated \\u escape".into());
        }
        let slice = &self.bytes[self.pos..self.pos + 4];
        if !slice.iter().all(|b| b.is_ascii_hexdigit()) {
            return Err("Invalid hex in \\u escape".into());
        }
        let hex = &self.src[self.pos..self.pos + 4];
        let code = u32::from_str_radix(hex, 16)
            .map_err(|_| "Invalid hex in \\u escape".to_string())?;
        self.pos += 4;
        Ok(code)
    }
    fn parse_str(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err("Expected '\"'".into());
        }
        self.pos += 1;
        let mut chunk_start = self.pos;
        let mut has_escape = false;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            match self.bytes[self.pos] {
                b'"' => {
                    let result = if !has_escape {
                        self.src[chunk_start..self.pos].to_string()
                    } else {
                        if self.pos > chunk_start {
                            out.push_str(&self.src[chunk_start..self.pos]);
                        }
                        out
                    };
                    self.pos += 1;
                    return Ok(result);
                }
                b'\\' => {
                    has_escape = true;
                    if self.pos > chunk_start {
                        out.push_str(&self.src[chunk_start..self.pos]);
                    }
                    self.pos += 1;
                    if self.pos >= self.bytes.len() {
                        return Err("Unterminated escape".into());
                    }
                    match self.bytes[self.pos] {
                        b'"' => { out.push('"'); self.pos += 1; }
                        b'\\' => { out.push('\\'); self.pos += 1; }
                        b'/' => { out.push('/'); self.pos += 1; }
                        b'n' => { out.push('\n'); self.pos += 1; }
                        b'r' => { out.push('\r'); self.pos += 1; }
                        b't' => { out.push('\t'); self.pos += 1; }
                        b'b' => { out.push('\u{0008}'); self.pos += 1; }
                        b'f' => { out.push('\u{000C}'); self.pos += 1; }
                        b'u' => {
                            self.pos += 1;
                            let code = self.parse_hex4()?;
                            if (0xD800..=0xDBFF).contains(&code)
                                && self.pos + 6 <= self.bytes.len()
                                && self.bytes[self.pos] == b'\\'
                                && self.bytes[self.pos + 1] == b'u'
                            {
                                let saved = self.pos;
                                self.pos += 2;
                                if let Ok(low) = self.parse_hex4() {
                                    if (0xDC00..=0xDFFF).contains(&low) {
                                        let combined =
                                            0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
                                        if let Some(ch) = char::from_u32(combined) {
                                            out.push(ch);
                                        }
                                    } else {
                                        self.pos = saved;
                                    }
                                } else {
                                    self.pos = saved;
                                }
                            } else if let Some(ch) = char::from_u32(code) {
                                out.push(ch);
                            }
                        }
                        _ => {
                            let ch = self.src[self.pos..].chars().next().unwrap();
                            out.push(ch);
                            self.pos += ch.len_utf8();
                        }
                    }
                    chunk_start = self.pos;
                }
                _ => {
                    self.pos += 1;
                }
            }
        }
        Err("Unterminated JSON string".into())
    }
    fn parse_num(&mut self) -> Result<JsonVal, String> {
        let start = self.pos;
        while self.pos < self.bytes.len()
            && matches!(
                self.bytes[self.pos],
                b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9'
            )
        {
            self.pos += 1;
        }
        let s = &self.src[start..self.pos];
        let n: f64 = s.parse().map_err(|_| format!("Invalid number '{s}'"))?;
        Ok(JsonVal::Num(n))
    }
    fn parse_arr(&mut self) -> Result<JsonVal, String> {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(format!("JSON nesting depth exceeds limit ({MAX_JSON_DEPTH})"));
        }
        self.depth += 1;
        let res = self.parse_arr_inner();
        self.depth -= 1;
        res
    }
    fn parse_arr_inner(&mut self) -> Result<JsonVal, String> {
        self.pos += 1; // '['
        let mut items = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonVal::Arr(items));
        }
        loop {
            items.push(self.parse_val()?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => { self.pos += 1; return Ok(JsonVal::Arr(items)); }
                _ => return Err(format!("Expected ',' or ']' at {}", self.pos)),
            }
        }
    }
    fn parse_obj(&mut self) -> Result<JsonVal, String> {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(format!("JSON nesting depth exceeds limit ({MAX_JSON_DEPTH})"));
        }
        self.depth += 1;
        let res = self.parse_obj_inner();
        self.depth -= 1;
        res
    }
    fn parse_obj_inner(&mut self) -> Result<JsonVal, String> {
        self.pos += 1; // '{'
        let mut pairs = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonVal::Obj(pairs));
        }
        loop {
            self.skip_ws();
            let key = self.parse_str()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(format!("Expected ':' at {}", self.pos));
            }
            self.pos += 1;
            let val = self.parse_val()?;
            pairs.push((key, val));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => { self.pos += 1; return Ok(JsonVal::Obj(pairs)); }
                _ => return Err(format!("Expected ',' or '}}' at {}", self.pos)),
            }
        }
    }
}

pub fn push_hex4(out: &mut String, v: u32) {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    out.push_str("\\u");
    out.push(HEX[((v >> 12) & 0xf) as usize] as char);
    out.push(HEX[((v >> 8) & 0xf) as usize] as char);
    out.push(HEX[((v >> 4) & 0xf) as usize] as char);
    out.push(HEX[(v & 0xf) as usize] as char);
}

const DEC_PAIRS: &str = "\
0001020304050607080910111213141516171819\
2021222324252627282930313233343536373839\
4041424344454647484950515253545556575859\
6061626364656667686970717273747576777879\
8081828384858687888990919293949596979899";

#[inline]
pub fn push_json_usize(out: &mut String, mut n: usize) {
    if n < 10 {
        let idx = n * 2 + 1;
        out.push_str(&DEC_PAIRS[idx..idx + 1]);
        return;
    }
    if n < 100 {
        let idx = n * 2;
        out.push_str(&DEC_PAIRS[idx..idx + 2]);
        return;
    }
    if n < 10_000 {
        let hi = n / 100;
        let lo = (n % 100) * 2;
        if hi < 10 {
            let idx = hi * 2 + 1;
            out.push_str(&DEC_PAIRS[idx..idx + 1]);
        } else {
            let idx = hi * 2;
            out.push_str(&DEC_PAIRS[idx..idx + 2]);
        }
        out.push_str(&DEC_PAIRS[lo..lo + 2]);
        return;
    }
    let pairs = DEC_PAIRS.as_bytes();
    let mut buf = [0u8; 20];
    let mut i = 20;
    while n >= 100 {
        let rem = (n % 100) * 2;
        n /= 100;
        i -= 2;
        buf[i] = pairs[rem];
        buf[i + 1] = pairs[rem + 1];
    }
    if n >= 10 {
        let rem = n * 2;
        i -= 2;
        buf[i] = pairs[rem];
        buf[i + 1] = pairs[rem + 1];
    } else {
        i -= 1;
        buf[i] = b'0' + n as u8;
    }
    if let Ok(s) = std::str::from_utf8(&buf[i..]) {
        out.push_str(s);
    }
}

/// Safe 8-byte SWAR detector for JSON escape bytes (`< 0x20`, `'"'`, or `'\\'`).
#[inline]
fn has_json_escape_u64(w: u64) -> bool {
    let ctrl = w.wrapping_sub(0x2020_2020_2020_2020) & !w & 0x8080_8080_8080_8080;
    let q = w ^ 0x2222_2222_2222_2222;
    let has_q = q.wrapping_sub(0x0101_0101_0101_0101) & !q & 0x8080_8080_8080_8080;
    let bs = w ^ 0x5C5C_5C5C_5C5C_5C5C;
    let has_bs = bs.wrapping_sub(0x0101_0101_0101_0101) & !bs & 0x8080_8080_8080_8080;
    (ctrl | has_q | has_bs) != 0
}

#[inline]
fn find_json_escape_byte(bytes: &[u8], mut i: usize) -> usize {
    let len = bytes.len();
    while i + 8 <= len {
        let w = u64::from_ne_bytes([
            bytes[i],
            bytes[i + 1],
            bytes[i + 2],
            bytes[i + 3],
            bytes[i + 4],
            bytes[i + 5],
            bytes[i + 6],
            bytes[i + 7],
        ]);
        if has_json_escape_u64(w) {
            let end = i + 8;
            while i < end {
                let b = bytes[i];
                if b < 0x20 || b == b'"' || b == b'\\' {
                    return i;
                }
                i += 1;
            }
            return end;
        }
        i += 8;
    }
    while i < len {
        let b = bytes[i];
        if b < 0x20 || b == b'"' || b == b'\\' {
            return i;
        }
        i += 1;
    }
    len
}

#[inline]
pub fn push_json_escaped_inner(out: &mut String, s: &str) {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let mut start = 0;
    while start < len {
        let hit = find_json_escape_byte(bytes, start);
        if hit > start {
            out.push_str(&s[start..hit]);
        }
        if hit == len {
            return;
        }
        match bytes[hit] {
            b'"' => out.push_str("\\\""),
            b'\\' => out.push_str("\\\\"),
            b'\n' => out.push_str("\\n"),
            b'\r' => out.push_str("\\r"),
            b'\t' => out.push_str("\\t"),
            c => push_hex4(out, c as u32),
        }
        start = hit + 1;
    }
}

pub fn push_json_escaped(out: &mut String, s: &str) {
    out.push('"');
    push_json_escaped_inner(out, s);
    out.push('"');
}

pub fn push_json_opt_str(out: &mut String, v: Option<&str>) {
    match v {
        Some(s) => push_json_escaped(out, s),
        None => out.push_str("null"),
    }
}

pub fn push_json_str_array(out: &mut String, items: &[String]) {
    out.push('[');
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        push_json_escaped(out, item);
    }
    out.push(']');
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_escaped_utf8_and_surrogate_pairs() {
        let raw = r#"{"plain":"hello world","utf8":"חֶסֶד — χάρις","esc":"line1\n\"quoted\"\\slash\t\u0041","emoji":"\uD83D\uDCD6"}"#;
        let val = parse_json(raw).expect("valid JSON");
        assert_eq!(val.get("plain").and_then(JsonVal::as_str), Some("hello world"));
        assert_eq!(val.get("utf8").and_then(JsonVal::as_str), Some("חֶסֶד — χάρις"));
        assert_eq!(val.get("esc").and_then(JsonVal::as_str), Some("line1\n\"quoted\"\\slash\tA"));
        assert_eq!(val.get("emoji").and_then(JsonVal::as_str), Some("📖"));
    }

    #[test]
    fn rejects_invalid_unicode_escape_without_panicking() {
        assert!(parse_json(r#""\u12é4""#).is_err());
        assert!(parse_json(r#""\u123""#).is_err());
        // Unknown multi-byte escape stays on valid UTF-8 boundary
        let v = parse_json("\"\\é ok\"").expect("parse unknown escape");
        assert_eq!(v.as_str(), Some("é ok"));
    }

    #[test]
    fn parses_large_json_string_in_linear_time() {
        let body = "@JHN.3.16\\n  note \\\"For God so loved the world — ἀγάπη\\\"\\n".repeat(4000);
        let raw = format!(r#"{{"source":"{body}"}}"#);
        let val = parse_json(&raw).expect("large JSON");
        let parsed = val.get("source").and_then(JsonVal::as_str).expect("source str");
        assert!(parsed.contains("ἀγάπη"));
        assert!(parsed.len() > 200_000);
    }

    #[test]
    fn swar_escape_and_fast_usize_match_scalar_exhaustively() {
        for byte in 0u8..=255 {
            let expected = byte < 0x20 || byte == b'"' || byte == b'\\';
            for lane in 0..8 {
                let mut arr = [b'a'; 8];
                arr[lane] = byte;
                let w = u64::from_ne_bytes(arr);
                assert_eq!(
                    has_json_escape_u64(w),
                    expected,
                    "SWAR mismatch for byte 0x{byte:02x} in lane {lane}"
                );
            }
        }
        for n in [0usize, 1, 9, 10, 99, 100, 176, 999, 1000, 9999, 10_000, 99_999, 123_456_789, usize::MAX] {
            let mut out = String::new();
            push_json_usize(&mut out, n);
            assert_eq!(out, n.to_string());
        }
    }
}

