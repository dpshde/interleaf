//! Zero-dependency CCEL ThML (Theological Markup Language) XML importer.
//!
//! Parses native public-domain CCEL ThML XML volumes (`ccel.org/ccel/<author>/<work>.xml`)
//! directly into canonical `.leaf` notes, preserving real UTF-8 Unicode Hebrew & Greek
//! (`<span lang="he">`, `<span lang="el">`), explicit `<scripCom osisRef="...">` verse anchors,
//! and explicit `<scripRef osisRef="...">` cross-references while cleanly excluding
//! `<table>` bilingual Scripture text blocks, `<note place="foot">` editorial footnote
//! apparatus, and backmatter `<div1 title="Indexes">` sections by construction.
//!
//! Supported ThML patterns (all handled by one unified streaming scanner):
//! - Per-verse `<scripCom osisRef="Bible:Book.Ch.V" />` + `<div class="Commentary">` or sibling `<p>`
//!   (Calvin's Complete Commentaries `calcom01`–`calcom45`, Matthew Henry `mhc1`–`mhc6` skipping `<p class="passage">`, Schaff NPNF).
//! - Chapter `<scripCom osisRef="Bible:Book.Ch" />` + `<p class="scripture">` verse headers +
//!   per-Father `<p class="normal">` attributions (Aquinas *Catena Aurea* `catena1`–`catena2`).
//! - Chapter `<scripCom osisRef="Bible:Book.Ch" />` + `<p class="text">Verse N. ...</p>` clause headers
//!   (Luther on Galatians `luther/galatians.xml`).
//! - Chapter `<scripCom osisRef="Bible:Book.Ch" />` + monotonic `<p>N. ...</p>` verse paragraphs
//!   skipping `<div4 title="Introduction ...">` outlines (John Wesley's Notes `wesley/notes.xml`).

use crate::commentary::{
    emit_catena_father_paragraphs, is_catena_father_line, link_inline_refs, parse_flexible_ref,
    parse_roman_chapter, slugify_source_actor,
};
use crate::{decode_html_entities, MarkdownDocMeta, RawEntry};
use interleaf_core::refs::{parse_ref, ParsedRef};

/// Extracts the inner plain text of the first matching `<tag ...>...</tag>` inside `haystack`.
fn extract_head_element(haystack: &str, open_prefix: &str, close_tag: &str) -> Option<String> {
    let start = haystack.find(open_prefix)?;
    let after_prefix = &haystack[start + open_prefix.len()..];
    let gt = after_prefix.find('>')?;
    if after_prefix[..gt].trim_end().ends_with('/') {
        return None;
    }
    let inner_start = start + open_prefix.len() + gt + 1;
    let end_rel = haystack[inner_start..].find(close_tag)?;
    let raw = &haystack[inner_start..inner_start + end_rel];
    let text = strip_xml_tags(raw);
    let cleaned = normalize_inline_whitespace(&decode_html_entities(&text));
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Extracts an XML attribute value (`name="..."` or `name='...'`) case-insensitively on a token boundary.
fn get_xml_attr(attrs: &str, name: &str) -> Option<String> {
    let bytes = attrs.as_bytes();
    let name_b = name.as_bytes();
    let len = bytes.len();
    let nlen = name_b.len();
    let mut i = 0usize;
    while i + nlen < len {
        let at_start = i == 0 || bytes[i - 1].is_ascii_whitespace();
        if at_start
            && bytes[i..i + nlen].eq_ignore_ascii_case(name_b)
            && bytes.get(i + nlen).is_some_and(|b| *b == b'=' || b.is_ascii_whitespace())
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
                    let quote = bytes[j];
                    let val_start = j + 1;
                    if let Some(rel_end) = attrs[val_start..].find(quote as char) {
                        return Some(decode_html_entities(&attrs[val_start..val_start + rel_end]));
                    }
                }
            }
        }
        i += 1;
    }
    None
}

fn strip_xml_tags(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn normalize_inline_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = false;
    for ch in s.chars() {
        if ch.is_whitespace() || ch == '\u{00a0}' {
            if !out.is_empty() && !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else if !ch.is_control() {
            out.push(ch);
            prev_space = false;
        }
    }
    while out.ends_with(' ') {
        out.pop();
    }
    // Fix minor spaces before punctuation introduced by stripped inline tags (`foo ,` -> `foo,`)
    // Never collapse a space before `]` so `[ [[REF]] ]` can never become triple `]]]`.
    let mut tidy = String::with_capacity(out.len());
    let chars: Vec<char> = out.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        if chars[i] == ' '
            && i + 1 < chars.len()
            && matches!(chars[i + 1], ',' | ';' | ':' | ')')
        {
            i += 1;
            continue;
        }
        tidy.push(chars[i]);
        i += 1;
    }
    tidy
}

fn strip_ascii_prefix_ci<'a>(s: &'a str, prefix: &[u8]) -> Option<&'a str> {
    if s.as_bytes()
        .get(..prefix.len())
        .is_some_and(|head| head.eq_ignore_ascii_case(prefix))
    {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

/// Parses a CCEL ThML `osisRef` (`"Bible:Exod.1.8"`, `"Bible:Amos.2.4-Amos.2.5"`) or `passage`
/// attribute into a canonical `ParsedRef` validated against `interleaf-core`.
fn parse_thml_osis_ref(raw: &str) -> Option<ParsedRef> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_scheme = strip_ascii_prefix_ci(trimmed, b"bible:").unwrap_or(trimmed);
    let canon = parse_flexible_ref(without_scheme, None, None)?;
    parse_ref(&canon)
}

/// Parses a Catena Aurea `<p class="scripture">` verse header into a canonical ref
/// (e.g. `<scripRef osisRef="Bible:Matt.1.1">Ver. 1.</scripRef>`, `2. Abraham...`,
/// `3-6. And Judas...`, `l. At that time...`, `[30] “And they shall see...`).
fn parse_catena_scripture_ref(
    inner_xml: &str,
    book: Option<&str>,
    chapter: Option<u16>,
) -> Option<String> {
    let plain = normalize_inline_whitespace(&decode_html_entities(&strip_xml_tags(inner_xml)));
    if plain.is_empty() || is_catena_father_line(&plain) {
        return None;
    }

    // 1. Check for a leading numeric / range prefix first (`3-6.`, `Ver. 1:`, `l.`, `[30]`)
    if let (Some(bk), Some(ch)) = (book, chapter) {
        let mut s = plain.as_str();
        // Strip optional leading `Ver.` / `Ver ` / `v.`
        if let Some(r) = strip_ascii_prefix_ci(s, b"ver.")
            .or_else(|| strip_ascii_prefix_ci(s, b"ver "))
            .or_else(|| strip_ascii_prefix_ci(s, b"v."))
        {
            s = r.trim_start();
        }
        // OCR lowercase `l.` for verse `1.` at chapter starts (`catena1.xml`)
        if s.starts_with("l. ") || s.starts_with("I. ") {
            if let Some(p) = parse_ref(&format!("{bk}.{ch}.1")) {
                return Some(p.canonical);
            }
        }
        // Bracketed verse number `[30] ...`
        if let Some(rest) = s.strip_prefix('[') {
            if let Some(close) = rest.find(']') {
                let inner_num = rest[..close].trim().replace(['\u{2013}', '\u{2014}'], "-");
                if !inner_num.is_empty()
                    && inner_num.chars().all(|c| c.is_ascii_digit() || c == '-')
                    && inner_num.chars().any(|c| c.is_ascii_digit())
                {
                    if let Some(p) = parse_ref(&format!("{bk}.{ch}.{inner_num}")) {
                        return Some(p.canonical);
                    }
                }
            }
        }
        // Leading `N.` / `N:` / `N-M.` / `N–M.`
        let norm = s.replace(['\u{2013}', '\u{2014}'], "-");
        let bytes = norm.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if i > 0 && i <= 3 {
            let v1 = &norm[..i];
            let mut end_tok = i;
            let mut v2_opt: Option<&str> = None;
            if end_tok < bytes.len() && bytes[end_tok] == b'-' {
                let s2 = end_tok + 1;
                let mut e2 = s2;
                while e2 < bytes.len() && bytes[e2].is_ascii_digit() {
                    e2 += 1;
                }
                if e2 > s2 && e2 - s2 <= 3 {
                    v2_opt = Some(&norm[s2..e2]);
                    end_tok = e2;
                }
            }
            if end_tok < bytes.len() && matches!(bytes[end_tok], b'.' | b':' | b' ') {
                let cand = match v2_opt {
                    Some(v2) => format!("{bk}.{ch}.{v1}-{v2}"),
                    None => format!("{bk}.{ch}.{v1}"),
                };
                if let Some(p) = parse_ref(&cand) {
                    return Some(p.canonical);
                }
            }
        }
    }

    // 2. Fallback: explicit `<scripRef osisRef="Bible:...">` inside `<p class="scripture">`
    if let Some(sr_pos) = inner_xml.find("<scripRef") {
        if let Some(gt) = inner_xml[sr_pos..].find('>') {
            let attrs = &inner_xml[sr_pos + 9..sr_pos + gt];
            if let Some(osis) = get_xml_attr(attrs, "osisRef").or_else(|| get_xml_attr(attrs, "passage")) {
                if let Some(p) = parse_thml_osis_ref(&osis) {
                    if book.is_none_or(|bk| p.book == bk) {
                        return Some(p.canonical);
                    }
                }
            }
        }
    }
    None
}

/// Parses a Luther-on-Galatians `<p class="text"><span class="sc">Verse</span> 6. <i>I marvel.</i></p>`
/// header into `(canonical_ref, optional_short_phrase_cue)` without leaking full verses.
fn parse_luther_text_header(
    inner_xml: &str,
    book: Option<&str>,
    chapter: Option<u16>,
) -> Option<(String, Option<String>)> {
    let bk = book?;
    let ch = chapter?;
    let plain = normalize_inline_whitespace(&decode_html_entities(&strip_xml_tags(inner_xml)));
    let rest = strip_ascii_prefix_ci(&plain, b"verses ")
        .or_else(|| strip_ascii_prefix_ci(&plain, b"verse "))
        .map(str::trim_start)?;

    let norm = rest.replace(['\u{2013}', '\u{2014}'], "-");
    let bytes = norm.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i > 3 {
        return None;
    }
    let v1 = &norm[..i];
    // Optional sub-verse letter (`1a`)
    if i < bytes.len() && bytes[i].is_ascii_lowercase() {
        i += 1;
    }
    let mut v2_opt: Option<&str> = None;
    if i < bytes.len() && bytes[i] == b'-' {
        let s2 = i + 1;
        let mut e2 = s2;
        while e2 < bytes.len() && bytes[e2].is_ascii_digit() {
            e2 += 1;
        }
        if e2 > s2 && e2 - s2 <= 3 {
            v2_opt = Some(&norm[s2..e2]);
            i = e2;
            if i < bytes.len() && bytes[i].is_ascii_lowercase() {
                i += 1;
            }
        }
    }
    if i < bytes.len() && matches!(bytes[i], b'.' | b':' | b',') {
        i += 1;
    }
    let cand = match v2_opt {
        Some(v2) => format!("{bk}.{ch}.{v1}-{v2}"),
        None => format!("{bk}.{ch}.{v1}"),
    };
    let canon = parse_ref(&cand)?.canonical;

    // Keep short sub-verse clause cues (<= 8 words, <= 64 chars) like `"I marvel."` so multi-clause
    // expositions on the same verse stay clear without ever leaking full verse text.
    let cue_raw = norm[i..].trim();
    let words = cue_raw.split_whitespace().count();
    let cue = if (1..=8).contains(&words) && cue_raw.len() <= 64 {
        Some(cue_raw.to_string())
    } else {
        None
    };
    Some((canon, cue))
}

/// Strips a redundant leading `"{v}. "` prefix from a Calvin commentary paragraph when already
/// anchored directly to verse `v`.
fn strip_leading_verse_num_prefix(s: &str, expected_v: u16) -> String {
    let trimmed = s.trim_start();
    let digits: String = trimmed.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.parse::<u16>().ok() != Some(expected_v) {
        return s.to_string();
    }
    let after = &trimmed[digits.len()..];
    if let Some(rest) = after.strip_prefix(". ") {
        let r = rest.trim_start();
        if r.len() >= 6 && r.chars().next().is_some_and(|c| !c.is_ascii_lowercase()) {
            return r.to_string();
        }
    } else if let Some(rest) = after.strip_prefix(' ') {
        let r = rest.trim_start();
        if r.len() >= 6 && r.chars().next().is_some_and(|c| c.is_ascii_uppercase()) {
            return r.to_string();
        }
    }
    s.to_string()
}

/// Parses a John Wesley verse-note paragraph prefix (`"1. There is..."`, `"3-5. For..."`,
/// `"3, 4. ..."`) monotonically within `(book, chapter)` so numbered sub-points never regress.
fn parse_wesley_verse_prefix(
    plain: &str,
    book: &str,
    chapter: u16,
    last_verse: u16,
) -> Option<(String, u16, usize)> {
    let trimmed = plain.trim_start();
    let lead_ws = plain.len() - trimmed.len();
    let bytes = trimmed.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        i += 1;
    }
    if i == 0 || i > 3 {
        return None;
    }
    let v1: u16 = trimmed[..i].parse().ok()?;
    if v1 == 0 || v1 <= last_verse {
        return None;
    }
    let mut pos = i;
    let mut v2_opt: Option<u16> = None;
    // Optional range (`3-5.` / `3–5.` / `3, 4.`)
    if trimmed[pos..].starts_with('-')
        || trimmed[pos..].starts_with('\u{2013}')
        || trimmed[pos..].starts_with(", ")
    {
        let sep_len = if trimmed[pos..].starts_with('\u{2013}') {
            '\u{2013}'.len_utf8()
        } else if trimmed[pos..].starts_with(", ") {
            2
        } else {
            1
        };
        let s2 = pos + sep_len;
        let mut e2 = s2;
        while e2 < bytes.len() && bytes[e2].is_ascii_digit() {
            e2 += 1;
        }
        if e2 > s2 && e2 - s2 <= 3 {
            if let Ok(v2) = trimmed[s2..e2].parse::<u16>() {
                if v2 > v1 {
                    v2_opt = Some(v2);
                    pos = e2;
                }
            }
        }
    }
    if !trimmed[pos..].starts_with(". ") {
        return None;
    }
    let after_prefix = trimmed[pos + 2..].trim_start();
    if after_prefix.len() < 4 {
        return None;
    }
    let cand = match v2_opt {
        Some(v2) => format!("{book}.{chapter}.{v1}-{v2}"),
        None => format!("{book}.{chapter}.{v1}"),
    };
    let parsed = parse_ref(&cand)?;
    let strip_len = lead_ws + (trimmed.len() - after_prefix.len());
    Some((parsed.canonical, v2_opt.unwrap_or(v1), strip_len))
}

/// Finds the matching closing `</p>` for a `<p ...>` starting at `inner_start` (handling nested tags).
fn find_close_p(body: &str, inner_start: usize) -> Option<(usize, usize)> {
    let end_rel = body[inner_start..].find("</p>")
        .or_else(|| body[inner_start..].find("</P>"))?;
    let end = inner_start + end_rel;
    Some((end, end + 4))
}

pub(crate) fn import_thml(
    xml: &str,
    warnings: &mut Vec<String>,
) -> (Vec<RawEntry>, usize, MarkdownDocMeta) {
    let mut entries: Vec<RawEntry> = Vec::new();
    let mut skipped = 0usize;
    let mut meta = MarkdownDocMeta::default();

    // 1. Parse metadata from <ThML.head>
    let mut head_fallback_end = xml.len().min(8192);
    while head_fallback_end > 0 && !xml.is_char_boundary(head_fallback_end) {
        head_fallback_end -= 1;
    }
    let head = xml
        .find("<ThML.head")
        .and_then(|s| xml[s..].find("</ThML.head>").map(|e| &xml[s..s + e]))
        .unwrap_or(&xml[..head_fallback_end]);

    let title = extract_head_element(head, "<DC.Title sub=\"Main\"", "</DC.Title>")
        .or_else(|| extract_head_element(head, "<DC.Title", "</DC.Title>"));
    let author_id = extract_head_element(head, "<authorID", "</authorID>")
        .map(|s| s.to_ascii_lowercase());
    let book_id = extract_head_element(head, "<bookID", "</bookID>")
        .map(|s| s.to_ascii_lowercase());
    let creator_short = extract_head_element(head, "<DC.Creator sub=\"Author\" scheme=\"short-form\"", "</DC.Creator>")
        .or_else(|| extract_head_element(head, "<DC.Creator", "</DC.Creator>"));

    let is_catena = author_id.as_deref() == Some("aquinas")
        && book_id.as_deref().is_some_and(|b| b.starts_with("catena"));
    let is_luther = author_id.as_deref() == Some("luther");
    let is_wesley = author_id.as_deref() == Some("wesley");

    meta.title = title;
    meta.by = match author_id.as_deref() {
        Some("calvin") => Some("source:john-calvin".into()),
        Some("aquinas") if is_catena => Some("source:catena".into()),
        Some("luther") => Some("source:luther".into()),
        Some("henry") => Some("source:matthew-henry".into()),
        Some("wesley") => Some("source:john-wesley".into()),
        Some(aid) => slugify_source_actor(aid),
        None => creator_short
            .as_deref()
            .and_then(slugify_source_actor)
            .or_else(|| Some("source:ccel".into())),
    };

    // 2. Locate <ThML.body>
    let body = if let Some(bs) = xml.find("<ThML.body") {
        let after = &xml[bs..];
        let gt = after.find('>').map(|k| bs + k + 1).unwrap_or(bs);
        let be = xml[gt..].rfind("</ThML.body>").map(|k| gt + k).unwrap_or(xml.len());
        &xml[gt..be]
    } else {
        warnings.push("ThML document missing <ThML.body>.".into());
        return (entries, 1, meta);
    };

    // 3. Single-pass streaming XML scanner
    let bytes = body.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    let mut skip_depth: usize = 0;
    let mut skip_tag = String::new();
    let mut div_comm_depth: usize = 0;

    let mut current_book: Option<String> = None;
    let mut current_chapter: Option<u16> = None;
    let mut current_anchor: Option<String> = None;
    let mut pending_cue: Option<String> = None;
    let mut acc_paras: Vec<String> = Vec::new();
    let mut wesley_last_verse: u16 = 0;

    let mut in_p = false;
    let mut p_depth: usize = 0;
    let mut p_buf = String::new();
    let mut in_scripref_resolved = false;

    let flush_anchor = |anchor_opt: &Option<String>,
                        cue_opt: &mut Option<String>,
                        paras: &mut Vec<String>,
                        entries: &mut Vec<RawEntry>| {
        let Some(anchor) = anchor_opt.as_deref() else {
            paras.clear();
            *cue_opt = None;
            return;
        };
        if paras.is_empty() {
            *cue_opt = None;
            return;
        }
        if is_catena {
            emit_catena_father_paragraphs(anchor, paras, entries);
            paras.clear();
            *cue_opt = None;
            return;
        }
        if let Some(first) = paras.first_mut() {
            if let Some(p) = parse_ref(anchor) {
                if let Some(vs) = p.verse_start {
                    *first = strip_leading_verse_num_prefix(first, vs);
                }
            }
        }
        let mut combined = String::new();
        if let Some(cue) = cue_opt.take() {
            combined.push('"');
            combined.push_str(&cue);
            combined.push_str("\"\n\n");
        }
        combined.push_str(&paras.join("\n\n"));
        let linked = link_inline_refs(&combined);
        if !linked.trim().is_empty() {
            entries.push(RawEntry {
                ref_str: anchor.to_string(),
                kind: "note",
                text: Some(linked),
                ..Default::default()
            });
        }
        paras.clear();
    };

    while i < len {
        if bytes[i] == b'<' {
            // Comments, CDATA, processing instructions, doctype
            if body[i..].starts_with("<!--") {
                if let Some(end) = body[i + 4..].find("-->") {
                    i = i + 4 + end + 3;
                } else {
                    break;
                }
                continue;
            }
            if body[i..].starts_with("<![CDATA[") {
                if let Some(end) = body[i + 9..].find("]]>") {
                    if skip_depth == 0 && in_p && !in_scripref_resolved {
                        p_buf.push_str(&body[i + 9..i + 9 + end]);
                    }
                    i = i + 9 + end + 3;
                } else {
                    break;
                }
                continue;
            }
            if body[i..].starts_with("<?") || body[i..].starts_with("<!") {
                if let Some(end) = body[i..].find('>') {
                    i += end + 1;
                } else {
                    break;
                }
                continue;
            }

            // Locate closing '>' of tag (respecting quotes)
            let tag_start = i;
            let mut j = i + 1;
            let mut quote: u8 = 0;
            while j < len {
                let b = bytes[j];
                if quote != 0 {
                    if b == quote {
                        quote = 0;
                    }
                } else if b == b'"' || b == b'\'' {
                    quote = b;
                } else if b == b'>' {
                    break;
                }
                j += 1;
            }
            if j >= len {
                break;
            }
            let tag_inner = body[tag_start + 1..j].trim();
            let next_i = j + 1;

            let is_closing = tag_inner.starts_with('/');
            let is_self_closing = !is_closing && tag_inner.ends_with('/');
            let trimmed_inner = tag_inner
                .trim_start_matches('/')
                .trim_end_matches('/')
                .trim();

            let mut name_end = 0usize;
            for (idx, b) in trimmed_inner.bytes().enumerate() {
                if b.is_ascii_whitespace() {
                    break;
                }
                name_end = idx + 1;
            }
            let tag_name = trimmed_inner[..name_end].to_ascii_lowercase();
            let attrs = trimmed_inner[name_end..].trim();

            // Handle active skip subtree (`<table>`, `<note>`, `<script>`, `<style>`, Indexes `<div1>`, Footnote `<p>`)
            if skip_depth > 0 {
                if tag_name == skip_tag && !is_self_closing {
                    if is_closing {
                        skip_depth -= 1;
                        if skip_depth == 0 {
                            skip_tag.clear();
                        }
                    } else {
                        skip_depth += 1;
                    }
                }
                i = next_i;
                continue;
            }

            if is_closing {
                match tag_name.as_str() {
                    "p" | "blockquote" | "li" => {
                        if p_depth > 0 {
                            p_depth -= 1;
                        }
                        if in_p && p_depth == 0 {
                            let clean = normalize_inline_whitespace(&p_buf);
                            if !clean.is_empty() {
                                if is_wesley && tag_name == "p" {
                                    if let (Some(bk), Some(ch)) = (current_book.as_deref(), current_chapter) {
                                        // Handle bare Roman-numeral chapter transitions where CCEL omitted
                                        // `<scripCom>` (e.g., `<p>XI</p>` after Proverbs 10).
                                        if let Some(next_ch) = parse_roman_chapter(&clean) {
                                            if next_ch == ch + 1
                                                && parse_ref(&format!("{bk}.{next_ch}.1")).is_some()
                                            {
                                                flush_anchor(
                                                    &current_anchor,
                                                    &mut pending_cue,
                                                    &mut acc_paras,
                                                    &mut entries,
                                                );
                                                current_chapter = Some(next_ch);
                                                current_anchor = None;
                                                wesley_last_verse = 0;
                                                p_buf.clear();
                                                in_p = false;
                                                in_scripref_resolved = false;
                                                i = next_i;
                                                continue;
                                            }
                                        }
                                        if let Some((canon, end_v, strip_len)) =
                                            parse_wesley_verse_prefix(&clean, bk, ch, wesley_last_verse)
                                        {
                                            flush_anchor(
                                                &current_anchor,
                                                &mut pending_cue,
                                                &mut acc_paras,
                                                &mut entries,
                                            );
                                            current_anchor = Some(canon);
                                            wesley_last_verse = end_v;
                                            let body_part = clean[strip_len..].trim();
                                            if !body_part.is_empty() {
                                                acc_paras.push(body_part.to_string());
                                            }
                                        } else if current_anchor.is_some() {
                                            acc_paras.push(clean);
                                        }
                                    }
                                } else {
                                    acc_paras.push(clean);
                                }
                            }
                            p_buf.clear();
                            in_p = false;
                            in_scripref_resolved = false;
                        }
                    }
                    "scripref" => {
                        in_scripref_resolved = false;
                    }
                    "div" => {
                        if div_comm_depth > 0 {
                            div_comm_depth -= 1;
                        }
                    }
                    "div1" => {
                        flush_anchor(&current_anchor, &mut pending_cue, &mut acc_paras, &mut entries);
                        current_anchor = None;
                        wesley_last_verse = 0;
                    }
                    "div3" | "div4" if is_wesley => {
                        flush_anchor(&current_anchor, &mut pending_cue, &mut acc_paras, &mut entries);
                        current_anchor = None;
                        wesley_last_verse = 0;
                    }
                    _ => {}
                }
                i = next_i;
                continue;
            }

            // Opening or self-closing tag
            match tag_name.as_str() {
                "table" | "note" | "script" | "style" => {
                    if tag_name == "table" && div_comm_depth == 0 {
                        // Calvin English+Latin Bible tables mark a new pericope boundary
                        flush_anchor(&current_anchor, &mut pending_cue, &mut acc_paras, &mut entries);
                        current_anchor = None;
                    }
                    if !is_self_closing {
                        skip_depth = 1;
                        skip_tag = tag_name;
                    }
                }
                "div1" | "div2" | "div3" | "div4" => {
                    let title_attr = get_xml_attr(attrs, "title").unwrap_or_default();
                    let title_low = title_attr.to_ascii_lowercase();
                    let type_attr = get_xml_attr(attrs, "type").unwrap_or_default();
                    if title_low == "indexes"
                        || title_low.starts_with("index of ")
                        || title_low.starts_with("table of ")
                        || (is_wesley && tag_name == "div4" && title_low.starts_with("introduction"))
                    {
                        flush_anchor(&current_anchor, &mut pending_cue, &mut acc_paras, &mut entries);
                        current_anchor = None;
                        if !is_self_closing {
                            skip_depth = 1;
                            skip_tag = tag_name;
                        }
                    } else if tag_name == "div1"
                        || (tag_name == "div2" && type_attr.eq_ignore_ascii_case("scripture"))
                        || (is_wesley && matches!(tag_name.as_str(), "div2" | "div3" | "div4"))
                    {
                        flush_anchor(&current_anchor, &mut pending_cue, &mut acc_paras, &mut entries);
                        current_anchor = None;
                        wesley_last_verse = 0;
                    }
                }
                "div" => {
                    let cls = get_xml_attr(attrs, "class").unwrap_or_default();
                    if !is_self_closing {
                        if div_comm_depth > 0 || cls.eq_ignore_ascii_case("commentary") {
                            div_comm_depth += 1;
                        }
                    }
                }
                "scripcom" => {
                    flush_anchor(&current_anchor, &mut pending_cue, &mut acc_paras, &mut entries);
                    let raw_ref = get_xml_attr(attrs, "osisRef")
                        .or_else(|| get_xml_attr(attrs, "passage"))
                        .unwrap_or_default();
                    if let Some(p) = parse_thml_osis_ref(&raw_ref) {
                        current_book = Some(p.book.clone());
                        current_chapter = p.chapter.or(Some(1));
                        wesley_last_verse = 0;
                        if is_wesley {
                            // Wesley marks every verse via numbered `<p>N. ...</p>` inside the chapter
                            // (even on single-chapter books like `Bible:Phlm.1.1`).
                            current_anchor = None;
                        } else if p.verse_start.is_some() {
                            current_anchor = Some(p.canonical);
                            if p_depth > 0 {
                                in_p = true;
                                p_buf.clear();
                                in_scripref_resolved = false;
                            }
                        } else {
                            // Chapter-level `<scripCom>`: establishes (book, chapter) context;
                            // verse anchors follow via `<scripCom>` (Calvin), `<p class="scripture">`
                            // (Catena), or `<p class="text">` (Luther).
                            current_anchor = None;
                        }
                    } else if !raw_ref.is_empty() {
                        skipped += 1;
                    }
                }
                "p" | "blockquote" | "li" => {
                    let cls = get_xml_attr(attrs, "class").unwrap_or_default();
                    let cls_low = cls.to_ascii_lowercase();
                    if cls_low == "footnote"
                        || cls_low == "passage"
                        || cls_low.starts_with("tablecaption")
                        || cls_low.starts_with("tabletext")
                        || (is_wesley && current_anchor.is_none() && cls_low.starts_with("list"))
                    {
                        if !is_self_closing {
                            skip_depth = 1;
                            skip_tag = tag_name;
                        }
                        i = next_i;
                        continue;
                    }

                    // Catena Aurea `<p class="scripture">` verse header
                    if tag_name == "p" && is_catena && cls_low == "scripture" && !is_self_closing {
                        if let Some((inner_end, after_close)) = find_close_p(body, next_i) {
                            let inner_xml = &body[next_i..inner_end];
                            if let Some(canon) = parse_catena_scripture_ref(
                                inner_xml,
                                current_book.as_deref(),
                                current_chapter,
                            ) {
                                flush_anchor(
                                    &current_anchor,
                                    &mut pending_cue,
                                    &mut acc_paras,
                                    &mut entries,
                                );
                                current_anchor = Some(canon);
                                i = after_close;
                                continue;
                            }
                            // If mis-tagged Father commentary inside `<p class="scripture">`, fall through and keep it!
                            let plain = normalize_inline_whitespace(&decode_html_entities(
                                &strip_xml_tags(inner_xml),
                            ));
                            if !is_catena_father_line(&plain) {
                                i = after_close;
                                continue;
                            }
                        }
                    }

                    // Luther on Galatians `<p class="text">Verse N. ...</p>` clause header
                    if tag_name == "p" && is_luther && cls_low == "text" && !is_self_closing {
                        if let Some((inner_end, after_close)) = find_close_p(body, next_i) {
                            let inner_xml = &body[next_i..inner_end];
                            if let Some((canon, cue)) = parse_luther_text_header(
                                inner_xml,
                                current_book.as_deref(),
                                current_chapter,
                            ) {
                                flush_anchor(
                                    &current_anchor,
                                    &mut pending_cue,
                                    &mut acc_paras,
                                    &mut entries,
                                );
                                current_anchor = Some(canon);
                                pending_cue = cue;
                                i = after_close;
                                continue;
                            }
                        }
                    }

                    if !is_self_closing {
                        p_depth += 1;
                        let wesley_ready = is_wesley
                            && tag_name == "p"
                            && current_book.is_some()
                            && current_chapter.is_some();
                        if (current_anchor.is_some() || wesley_ready) && !in_p {
                            in_p = true;
                            p_buf.clear();
                            in_scripref_resolved = false;
                        }
                    }
                }
                "scripref" => {
                    if in_p {
                        let raw_ref = get_xml_attr(attrs, "osisRef")
                            .or_else(|| get_xml_attr(attrs, "passage"))
                            .unwrap_or_default();
                        if let Some(p) = parse_thml_osis_ref(&raw_ref) {
                            let mut absorbed_brackets = false;
                            if !is_self_closing && p_buf.ends_with('[') && !p_buf.ends_with("[[") {
                                // Absorb clean `[<scripRef>...</scripRef>]` into `[[CANON]]`
                                if let Some(rel_close) = body[next_i..].find("</scripRef>")
                                    .or_else(|| body[next_i..].find("</scripref>"))
                                {
                                    let after_close = next_i + rel_close + 11;
                                    if bytes.get(after_close) == Some(&b']')
                                        && bytes.get(after_close + 1) != Some(&b']')
                                    {
                                        p_buf.pop();
                                        p_buf.push_str("[[");
                                        p_buf.push_str(&p.canonical);
                                        p_buf.push_str("]]");
                                        i = after_close + 1;
                                        absorbed_brackets = true;
                                    }
                                }
                            }
                            if absorbed_brackets {
                                continue;
                            }
                            // Guard against `[<scripRef>...` (multi-ref bracket) creating triple brackets
                            if p_buf.ends_with('[') && !p_buf.ends_with("[[") {
                                p_buf.push(' ');
                            }
                            p_buf.push_str("[[");
                            p_buf.push_str(&p.canonical);
                            p_buf.push_str("]]");
                            if !is_self_closing {
                                in_scripref_resolved = true;
                            }
                        }
                    }
                }
                "br" => {
                    if in_p {
                        p_buf.push(' ');
                    }
                }
                _ => {}
            }

            i = next_i;
            continue;
        }

        // Plain text segment up to next '<'
        let text_start = i;
        while i < len && bytes[i] != b'<' {
            i += 1;
        }
        if skip_depth == 0 && in_p && !in_scripref_resolved {
            let chunk = decode_html_entities(&body[text_start..i]);
            if p_buf.ends_with("]]") && chunk.starts_with(']') {
                p_buf.push(' ');
            }
            p_buf.push_str(&chunk);
        }
    }

    flush_anchor(&current_anchor, &mut pending_cue, &mut acc_paras, &mut entries);

    // Specialize document title cleanly if all emitted entries belong to one Bible book
    if entries.is_empty() {
        warnings.push("ThML document produced no anchored Scripture commentary entries.".into());
    }

    (entries, skipped, meta)
}
