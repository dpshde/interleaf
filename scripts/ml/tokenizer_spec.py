"""Exact deterministic Word-Aligned WordPiece tokenizer shared between Python training
and pure zero-dependency Rust (`crates/interleaf-core/src/extract.rs`).

Every helper uses explicit ASCII/Unicode character tables (zero ICU/unicodedata drift)
so Python and Rust produce bit-identical UTF-8 byte offsets and token IDs.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List, Sequence, Tuple

PAD_ID = 0
UNK_ID = 1
CLS_ID = 2
SEP_ID = 3
NL_ID = 4
SPECIAL_TOKENS = ("[PAD]", "[UNK]", "[CLS]", "[SEP]", "[NL]")

MAX_PIECES_PER_WORD = 8
MAX_SUBTOKEN_CHARS = 48
MAX_SEQ_LEN = 192

ROLE_NAMES = ("commentary", "paraphrase", "ref_cue", "date_meta", "noise")
BORDER_NAMES = ("none", "clause", "thought", "topic")
REL_NAMES = ("see", "quotes", "alludes", "fulfills", "parallel", "contrasts")

ROLE_COMMENTARY = 0
ROLE_PARAPHRASE = 1
ROLE_REF_CUE = 2
ROLE_DATE_META = 3
ROLE_NOISE = 4

BORDER_NONE = 0
BORDER_CLAUSE = 1
BORDER_THOUGHT = 2
BORDER_TOPIC = 3

REL_SEE = 0
REL_QUOTES = 1
REL_ALLUDES = 2
REL_FULFILLS = 3
REL_PARALLEL = 4
REL_CONTRASTS = 5

_LATIN_FOLD: Dict[str, str] = {
    "À": "a", "Á": "a", "Â": "a", "Ã": "a", "Ä": "a", "Å": "a",
    "à": "a", "á": "a", "â": "a", "ã": "a", "ä": "a", "å": "a",
    "Ç": "c", "ç": "c",
    "È": "e", "É": "e", "Ê": "e", "Ë": "e",
    "è": "e", "é": "e", "ê": "e", "ë": "e",
    "Ì": "i", "Í": "i", "Î": "i", "Ï": "i",
    "ì": "i", "í": "i", "î": "i", "ï": "i",
    "Ñ": "n", "ñ": "n",
    "Ò": "o", "Ó": "o", "Ô": "o", "Õ": "o", "Ö": "o", "Ø": "o",
    "ò": "o", "ó": "o", "ô": "o", "õ": "o", "ö": "o", "ø": "o",
    "Ù": "u", "Ú": "u", "Û": "u", "Ü": "u",
    "ù": "u", "ú": "u", "û": "u", "ü": "u",
    "Ý": "y", "ý": "y", "ÿ": "y",
    "Æ": "ae", "æ": "ae", "Œ": "oe", "œ": "oe", "ß": "ss",
    "\u2018": "'", "\u2019": "'", "`": "'",
    "\u201c": '"', "\u201d": '"',
    "\u2013": "-", "\u2014": "-", "\u2212": "-",
    "\u2260": "!=", "\u2192": "->", "\u2194": "<->", "\u2026": "...",
    "\u2022": "-", "\u00b7": "-",
}


def is_ws_char(ch: str) -> bool:
    o = ord(ch)
    return (
        o in (0x20, 0x09, 0x0D, 0x0A, 0x00A0, 0x3000)
        or (0x2000 <= o <= 0x200B)
    )


def is_ascii_punct(ch: str) -> bool:
    o = ord(ch)
    return (
        (33 <= o <= 47)
        or (58 <= o <= 64)
        or (91 <= o <= 96)
        or (123 <= o <= 126)
    )


@dataclass(frozen=True)
class RawWord:
    byte_start: int
    byte_end: int
    newline_before: bool
    text: str


def split_raw_words(text: str) -> List[RawWord]:
    """Split UTF-8 text into RawWord spans with exact UTF-8 byte offsets."""
    words: List[RawWord] = []
    byte_pos = 0
    in_word = False
    word_start_byte = 0
    word_start_char = 0
    saw_newline = False
    word_nl_before = False

    for idx, ch in enumerate(text):
        ch_len = len(ch.encode("utf-8"))
        if is_ws_char(ch):
            if in_word:
                words.append(
                    RawWord(
                        byte_start=word_start_byte,
                        byte_end=byte_pos,
                        newline_before=word_nl_before,
                        text=text[word_start_char:idx],
                    )
                )
                in_word = False
                saw_newline = False
            if ch == "\n":
                saw_newline = True
        else:
            if not in_word:
                in_word = True
                word_start_byte = byte_pos
                word_start_char = idx
                word_nl_before = saw_newline and len(words) > 0
                saw_newline = False
        byte_pos += ch_len

    if in_word:
        words.append(
            RawWord(
                byte_start=word_start_byte,
                byte_end=byte_pos,
                newline_before=word_nl_before,
                text=text[word_start_char:],
            )
        )
    return words


def fold_for_vocab(word_text: str) -> str:
    """Fold accents/smart punctuation/case for vocab lookup ONLY (never mutates user prose)."""
    out: List[str] = []
    for ch in word_text:
        o = ord(ch)
        if o <= 0x1F or o in (0xFEFF, 0x200D):
            continue
        mapped = _LATIN_FOLD.get(ch)
        if mapped is not None:
            out.append(mapped)
        elif 65 <= o <= 90:
            out.append(chr(o + 32))
        else:
            out.append(ch)
    return "".join(out)


def split_punct_subtokens(folded: str) -> List[str]:
    out: List[str] = []
    cur: List[str] = []
    for ch in folded:
        if is_ascii_punct(ch):
            if cur:
                out.append("".join(cur))
                cur.clear()
            out.append(ch)
        else:
            cur.append(ch)
    if cur:
        out.append("".join(cur))
    return out


def word_to_pieces(word_text: str, vocab: Dict[str, int]) -> List[int]:
    folded = fold_for_vocab(word_text)
    if not folded:
        return [UNK_ID]
    pieces: List[int] = []
    for sub in split_punct_subtokens(folded):
        if len(pieces) >= MAX_PIECES_PER_WORD:
            break
        if len(sub) > MAX_SUBTOKEN_CHARS:
            pieces.append(UNK_ID)
            continue
        start = 0
        n = len(sub)
        sub_pieces: List[int] = []
        failed = False
        while start < n:
            end = n
            found = -1
            while start < end:
                cand = sub[start:end] if start == 0 else "##" + sub[start:end]
                tid = vocab.get(cand)
                if tid is not None:
                    found = tid
                    break
                end -= 1
            if found == -1:
                failed = True
                break
            sub_pieces.append(found)
            start = end
        if failed or not sub_pieces:
            pieces.append(UNK_ID)
        else:
            remain = MAX_PIECES_PER_WORD - len(pieces)
            pieces.extend(sub_pieces[:remain])
    return pieces if pieces else [UNK_ID]


def encode_words_window(
    words: Sequence[RawWord],
    vocab: Dict[str, int],
    max_seq_len: int = MAX_SEQ_LEN,
) -> Tuple[List[int], List[Tuple[int, int]]]:
    """Encode a list of RawWords into `[CLS] ... [SEP]` token IDs and `(first_pos, last_pos)` per word.

    Truncates cleanly at whole-word boundaries if `len > max_seq_len`.
    """
    ids: List[int] = [CLS_ID]
    spans: List[Tuple[int, int]] = []
    for idx, w in enumerate(words):
        pieces = word_to_pieces(w.text, vocab)
        need_nl = 1 if (idx > 0 and w.newline_before) else 0
        if len(ids) + need_nl + len(pieces) + 1 > max_seq_len:
            break
        if need_nl:
            ids.append(NL_ID)
        first = len(ids)
        ids.extend(pieces)
        last = len(ids) - 1
        spans.append((first, last))
    ids.append(SEP_ID)
    return ids, spans


def iter_word_windows(
    words: Sequence[RawWord],
    vocab: Dict[str, int],
    max_seq_len: int = MAX_SEQ_LEN,
    stride_words: int = 48,
) -> List[Tuple[int, List[int], List[Tuple[int, int]]]]:
    """Cover arbitrarily long word lists with bounded overlapping windows `(word_offset, ids, spans)`."""
    if not words:
        return []
    out: List[Tuple[int, List[int], List[Tuple[int, int]]]] = []
    w_start = 0
    total = len(words)
    while w_start < total:
        ids, spans = encode_words_window(words[w_start:], vocab, max_seq_len=max_seq_len)
        count = len(spans)
        if count == 0:
            break
        out.append((w_start, ids, spans))
        if w_start + count >= total:
            break
        step = max(1, count - min(stride_words, count // 3))
        w_start += step
    return out
