//! Canonical phrase-mark matching for Interleaf (`mark <style> "phrase"`).
//!
//! Single source of truth across Web Reader, Omnibox, Share, Note Engraver, Graph View,
//! Landing, `<interleaf-passage>` Embed, native iOS, and Go TUI.
//!
//! Matching semantics:
//! 1. Normalize typographic punctuation (smart quotes/apostrophes, en/em dashes),
//!    Unicode lowercase, and collapse internal whitespace runs to a single ASCII space.
//!    Outer whitespace on `quote` is trimmed so stray spaces never highlight whitespace
//!    or silently change behavior across hosts.
//! 2. **Pass 1 (word-boundary-first):** Whenever the normalized quote starts on a word
//!    character, require a non-word boundary (or start of text) on the left; whenever it
//!    ends on a word character, require a non-word boundary (or end of text) on the right.
//!    Thus `"no"` matches the standalone word `no` in *"there is now no condemnation"*,
//!    never the prefix of `now`.
//! 3. **Pass 2 (substring fallback):** Only when Pass 1 finds zero matches AND the
//!    normalized quote is not a single isolated word character (avoiding mid-word
//!    single-letter flashes while typing), fall back to plain non-overlapping substring
//!    matching (e.g. `"condemn"` inside *"condemnation"*).

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhraseSpan {
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy)]
struct NormChar {
    ch: char,
    byte_start: usize,
    byte_end: usize,
}

#[inline]
pub(crate) fn is_combining_word_mark(ch: char) -> bool {
    matches!(
        ch as u32,
        0x0300..=0x036F // Combining Diacritical Marks (Greek polytonic, Latin accents)
        | 0x0591..=0x05BD // Hebrew cantillation & vowel points (nikkud), excluding MAQAF (05BE)
        | 0x05BF // Hebrew point RAFE (excluding PASEQ 05C0)
        | 0x05C1..=0x05C2 // Hebrew SHIN/SIN dots (excluding SOF PASUQ 05C3)
        | 0x05C4..=0x05C5 // Hebrew upper/lower dots (excluding NUN HAFUKHA 05C6)
        | 0x05C7 // Hebrew QAMATS QATAN
        | 0x064B..=0x065F // Arabic harakat
        | 0x1AB0..=0x1AFF // Combining Diacritical Marks Extended
        | 0x1DC0..=0x1DFF // Combining Diacritical Marks Supplement
        | 0xFE20..=0xFE2F // Combining Half Marks
    )
}

#[inline]
pub(crate) fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || is_combining_word_mark(ch)
}

#[inline]
pub(crate) fn fold_punctuation(ch: char) -> Option<char> {
    match ch {
        '\u{2018}' | '\u{2019}' | '\u{02BC}' => Some('\''),
        '\u{201C}' | '\u{201D}' => Some('"'),
        '\u{2014}' | '\u{2013}' | '\u{2012}' | '\u{2011}' | '\u{2010}' => Some('-'),
        _ => None,
    }
}

#[inline]
pub(crate) fn fold_lowercase_char(ch: char) -> char {
    // Greek final sigma (ς U+03C2) folds to medial sigma (σ U+03C3) so "ΛΟΓΟΣ" matches "λογος".
    if ch == '\u{03C2}' {
        '\u{03C3}'
    } else {
        ch
    }
}

#[inline]
fn is_interior_apostrophe(hay: &[NormChar], idx: usize) -> bool {
    hay[idx].ch == '\''
        && idx > 0
        && idx + 1 < hay.len()
        && is_word_char(hay[idx - 1].ch)
        && is_word_char(hay[idx + 1].ch)
}

fn normalize_text_mapped(text: &str) -> Vec<NormChar> {
    let mut out: Vec<NormChar> = Vec::with_capacity(text.len());
    let mut in_space = false;

    for (byte_start, ch) in text.char_indices() {
        let byte_end = byte_start + ch.len_utf8();
        if ch.is_whitespace() {
            if in_space {
                if let Some(last) = out.last_mut() {
                    last.byte_end = byte_end;
                }
            } else {
                out.push(NormChar {
                    ch: ' ',
                    byte_start,
                    byte_end,
                });
                in_space = true;
            }
            continue;
        }
        in_space = false;
        if let Some(folded) = fold_punctuation(ch) {
            out.push(NormChar {
                ch: folded,
                byte_start,
                byte_end,
            });
        } else {
            for lower in ch.to_lowercase() {
                out.push(NormChar {
                    ch: fold_lowercase_char(lower),
                    byte_start,
                    byte_end,
                });
            }
        }
    }
    out
}

fn normalize_quote(quote: &str) -> Vec<char> {
    let trimmed = quote.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(trimmed.len());
    let mut in_space = false;

    for ch in trimmed.chars() {
        if ch.is_whitespace() {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
            continue;
        }
        in_space = false;
        if let Some(folded) = fold_punctuation(ch) {
            out.push(folded);
        } else {
            out.extend(ch.to_lowercase().map(fold_lowercase_char));
        }
    }
    out
}

#[inline]
fn matches_at(hay: &[NormChar], pos: usize, needle: &[char]) -> bool {
    for (j, &q) in needle.iter().enumerate() {
        if hay[pos + j].ch != q {
            return false;
        }
    }
    true
}

/// Finds canonical phrase highlight spans in `text` as UTF-8 byte ranges.
///
/// When `find_all` is `false`, returns at most the first matching span (static `mark`).
/// When `find_all` is `true`, returns all non-overlapping matching spans (`rule` quote marks).
pub fn find_phrase_spans_utf8(text: &str, quote: &str, find_all: bool) -> Vec<PhraseSpan> {
    let needle = normalize_quote(quote);
    if needle.is_empty() || text.is_empty() {
        return Vec::new();
    }
    let hay = normalize_text_mapped(text);
    let q_len = needle.len();
    if q_len > hay.len() {
        return Vec::new();
    }

    let need_left = is_word_char(needle[0]);
    let need_right = is_word_char(needle[q_len - 1]);

    // Pass 1: Whole-word boundary matches first.
    let mut spans = Vec::new();
    let mut pos = 0usize;
    while pos + q_len <= hay.len() {
        if matches_at(&hay, pos, &needle) {
            let mid_left = pos > 0 && hay[pos - 1].byte_start == hay[pos].byte_start;
            let mid_right = pos + q_len < hay.len()
                && hay[pos + q_len - 1].byte_end == hay[pos + q_len].byte_end;
            let left_ok = !mid_left
                && (!need_left
                    || pos == 0
                    || (!is_word_char(hay[pos - 1].ch) && !is_interior_apostrophe(&hay, pos - 1)));
            let right_ok = !mid_right
                && (!need_right
                    || pos + q_len == hay.len()
                    || (!is_word_char(hay[pos + q_len].ch)
                        && !is_interior_apostrophe(&hay, pos + q_len)));
            if left_ok && right_ok {
                let end_byte = hay[pos + q_len - 1].byte_end;
                spans.push(PhraseSpan {
                    start: hay[pos].byte_start,
                    end: end_byte,
                });
                if !find_all {
                    return spans;
                }
                pos += q_len;
                while pos < hay.len() && hay[pos].byte_start < end_byte {
                    pos += 1;
                }
                continue;
            }
        }
        pos += 1;
    }

    if !spans.is_empty() {
        return spans;
    }

    // Do not fall back to mid-word single-letter highlighting for 1-char word queries
    // (e.g. half-typed `"n"` in live editors; standalone `"I"` / `"a"` already matched in Pass 1).
    if q_len == 1 && need_left {
        return spans;
    }

    // Pass 2: Substring fallback when no whole-word match exists.
    pos = 0;
    while pos + q_len <= hay.len() {
        if matches_at(&hay, pos, &needle) {
            let end_byte = hay[pos + q_len - 1].byte_end;
            spans.push(PhraseSpan {
                start: hay[pos].byte_start,
                end: end_byte,
            });
            if !find_all {
                return spans;
            }
            pos += q_len;
            while pos < hay.len() && hay[pos].byte_start < end_byte {
                pos += 1;
            }
            continue;
        }
        pos += 1;
    }

    spans
}

/// Finds canonical phrase highlight spans in `text` as UTF-16 code-unit ranges
/// (for JavaScript/TypeScript `String.slice`, DOM `TextNode`, and Apple `NSRange`).
pub fn find_phrase_spans_utf16(text: &str, quote: &str, find_all: bool) -> Vec<PhraseSpan> {
    let utf8_spans = find_phrase_spans_utf8(text, quote, find_all);
    if utf8_spans.is_empty() {
        return utf8_spans;
    }
    let mut out = Vec::with_capacity(utf8_spans.len());
    let mut cursor_byte = 0usize;
    let mut cursor_utf16 = 0usize;

    for sp in utf8_spans {
        if sp.start < cursor_byte
            || sp.end < sp.start
            || sp.end > text.len()
            || !text.is_char_boundary(sp.start)
            || !text.is_char_boundary(sp.end)
        {
            continue;
        }
        cursor_utf16 += text[cursor_byte..sp.start].encode_utf16().count();
        let start_u16 = cursor_utf16;
        cursor_utf16 += text[sp.start..sp.end].encode_utf16().count();
        let end_u16 = cursor_utf16;
        cursor_byte = sp.end;
        out.push(PhraseSpan {
            start: start_u16,
            end: end_u16,
        });
    }
    out
}

/// Convenience helper returning the first UTF-16 phrase highlight span, if any.
pub fn find_phrase_span_utf16(text: &str, quote: &str) -> Option<PhraseSpan> {
    find_phrase_spans_utf16(text, quote, false).into_iter().next()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slice_utf8<'a>(text: &'a str, sp: PhraseSpan) -> &'a str {
        &text[sp.start..sp.end]
    }

    fn slice_utf16(text: &str, sp: PhraseSpan) -> String {
        let units: Vec<u16> = text.encode_utf16().collect();
        String::from_utf16(&units[sp.start..sp.end]).unwrap()
    }

    #[test]
    fn prefers_whole_word_over_mid_word_prefix() {
        let v = "Therefore, there is now no condemnation for those who are in Christ Jesus.";
        let sp = find_phrase_spans_utf8(v, "no", false);
        assert_eq!(sp, vec![PhraseSpan { start: 24, end: 26 }]);
        assert_eq!(slice_utf8(v, sp[0]), "no");
    }

    #[test]
    fn trailing_space_still_matches_clean_whole_word() {
        let v = "Therefore, there is now no condemnation for those who are in Christ Jesus.";
        let sp = find_phrase_spans_utf8(v, "no ", false);
        assert_eq!(sp, vec![PhraseSpan { start: 24, end: 26 }]);
        assert_eq!(slice_utf8(v, sp[0]), "no");
    }

    #[test]
    fn falls_back_to_substring_when_no_whole_word_match_exists() {
        let v = "Therefore, there is now no condemnation for those who are in Christ Jesus.";
        let sp = find_phrase_spans_utf8(v, "condemn", false);
        assert_eq!(sp.len(), 1);
        assert_eq!(slice_utf8(v, sp[0]), "condemn");
    }

    #[test]
    fn single_char_word_matches_whole_word_only() {
        let v1 = "Jesus answered, “I am the way and the truth and the life.”";
        let sp1 = find_phrase_spans_utf8(v1, "I", false);
        assert_eq!(sp1.len(), 1);
        assert_eq!(slice_utf8(v1, sp1[0]), "I");

        let v2 = "Therefore, there is now no condemnation for those who are in Christ Jesus.";
        assert!(find_phrase_spans_utf8(v2, "n", false).is_empty());
        assert!(find_phrase_spans_utf8(v2, "   ", false).is_empty());
    }

    #[test]
    fn normalizes_smart_quotes_dashes_and_whitespace() {
        let v = "God’s   steadfast love—endures forever! “Abba, Father!”";
        let sp1 = find_phrase_spans_utf8(v, "God's steadfast love-endures", false);
        assert_eq!(sp1.len(), 1);
        assert_eq!(slice_utf8(v, sp1[0]), "God’s   steadfast love—endures");

        let sp2 = find_phrase_spans_utf8(v, "Abba, Father!", false);
        assert_eq!(sp2.len(), 1);
        assert_eq!(slice_utf8(v, sp2[0]), "Abba, Father!");
    }

    #[test]
    fn utf16_offsets_handle_multibyte_punctuation_and_surrogates() {
        let v = "“Therefore, there is now no condemnation” — 📖 in Christ.";
        let sp_u16 = find_phrase_span_utf16(v, "no").expect("should match standalone no");
        assert_eq!(slice_utf16(v, sp_u16), "no");

        let sp_after = find_phrase_span_utf16(v, "in Christ").expect("should match after emoji");
        assert_eq!(slice_utf16(v, sp_after), "in Christ");
    }

    #[test]
    fn find_all_returns_all_whole_word_occurrences_skipping_mid_word() {
        let v = "Now no one says no to nowhere.";
        let all = find_phrase_spans_utf8(v, "no", true);
        assert_eq!(all.len(), 2);
        assert_eq!(slice_utf8(v, all[0]), "no");
        assert_eq!(slice_utf8(v, all[1]), "no");
        assert_eq!(all[0].start, 4);
        assert_eq!(all[1].start, 16);
    }

    #[test]
    fn context_phrase_disambiguates_repeated_words() {
        let v = "For in Christ Jesus the law of the Spirit of life set you free from the law of sin and death.";
        let sp1 = find_phrase_spans_utf8(v, "law", false);
        assert_eq!(sp1[0].start, 24);
        let sp2 = find_phrase_spans_utf8(v, "law of sin", false);
        assert_eq!(slice_utf8(v, sp2[0]), "law of sin");
        assert_eq!(sp2[0].start, 72);
    }

    #[test]
    fn red_team_multichar_lowercase_hebrew_sigma_hyphen_and_contractions() {
        // Multi-char lowercase (İ -> i + U+0307) overlapping spans must never panic.
        let spans = find_phrase_spans_utf16("\u{0307}\u{0130}i", "\u{0307}i", true);
        assert!(spans.len() <= 2);
        // Hebrew punctuation MAQAF (U+05BE) and SOF PASUQ (U+05C3) act as word boundaries, not word chars.
        let heb = "בְּרֵאשִׁית בָּרָא אֱלֹהִים׃";
        let sp_heb = find_phrase_spans_utf8(heb, "אֱלֹהִים", false);
        assert_eq!(sp_heb.len(), 1);
        assert_eq!(slice_utf8(heb, sp_heb[0]), "אֱלֹהִים");
        let heb_maqaf = "אֶת־הַשָּׁמַיִם";
        let sp_et = find_phrase_spans_utf8(heb_maqaf, "אֶת", false);
        assert_eq!(sp_et.len(), 1);
        assert_eq!(slice_utf8(heb_maqaf, sp_et[0]), "אֶת");
        // Greek final sigma folds to medial sigma.
        let grk = "ἐν ἀρχῇ ἦν ὁ λόγος";
        let sp_grk = find_phrase_spans_utf8(grk, "ΛΌΓΟΣ", false);
        assert_eq!(sp_grk.len(), 1);
        assert_eq!(slice_utf8(grk, sp_grk[0]), "λόγος");
        // Unicode hyphen U+2010 folds to ASCII hyphen.
        let hyp = "loving\u{2010}kindness";
        let sp_hyp = find_phrase_spans_utf8(hyp, "loving-kindness", false);
        assert_eq!(sp_hyp.len(), 1);
        // Contraction apostrophe prevents false standalone matches inside Lord's / He's.
        assert!(find_phrase_spans_utf8("The Lord’s steadfast love.", "s", false).is_empty());
        let he_v = "He’s here and he knows.";
        let sp_he = find_phrase_spans_utf8(he_v, "he", false);
        assert_eq!(sp_he.len(), 1);
        assert_eq!(slice_utf8(he_v, sp_he[0]), "he");
        assert!(sp_he[0].start > 5, "should skip contraction He's and match standalone he");
    }
}
