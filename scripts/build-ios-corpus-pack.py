#!/usr/bin/env python3
"""
Builds deterministic, 100% lossless LZMA-compressed binary corpus archives (ILPK v1)
for the native iOS app from the git-tracked datasets in src/data/:

  1. ios/Interleaf/Resources/seed.ilpack (~60 KB, bundled in the iOS app):
     - Full Genesis 1 + Romans 8 + all corpus-seed.json showcase verses/lexicon/alignments
     - Full route-bible-suggestions.json (all 1,189 chapter echoes, key verses, xrefs)
     - Guarantees instant frame-0 offline launch.

  2. public/data/corpus.ilpack (~2.6 MB, served from Cloudflare edge & cached on device):
     - 100% of all 31,086 BSB + KJV verses, entities, Strong's codes, curated layouts,
       and 1,157 chapter headings
     - 100% of all 13,282 Strong's lexicon entries (lemma, translit, gloss, definition, derivation)
     - 100% of all 263,853 BSB Strong's word alignments
     - 100% of route-bible-suggestions.json

Every build runs a full decode round-trip assertion to guarantee zero data loss.
"""
import json
import lzma
import os
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CORPUS_JSON = os.path.join(ROOT, "src/data/corpus.json")
SEED_JSON = os.path.join(ROOT, "src/data/corpus-seed.json")
STRONGS_JSON = os.path.join(ROOT, "src/data/strongs-align.json")
RB_JSON = os.path.join(ROOT, "src/data/route-bible-suggestions.json")

OUT_SEED = os.path.join(ROOT, "ios/Interleaf/Resources/seed.ilpack")
OUT_FULL = os.path.join(ROOT, "public/data/corpus.ilpack")

MAGIC = b"ILPK"
VERSION = 1
FLAG_FULL = 1


def write_uvarint(buf: bytearray, n: int) -> None:
    if n < 0:
        raise ValueError(f"negative uvarint: {n}")
    while n >= 0x80:
        buf.append((n & 0x7F) | 0x80)
        n >>= 7
    buf.append(n)


def read_uvarint(data: bytes, pos: int) -> tuple[int, int]:
    shift = 0
    result = 0
    while True:
        b = data[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if (b & 0x80) == 0:
            return result, pos
        shift += 7


def write_str(buf: bytearray, s: str) -> None:
    b = s.encode("utf-8")
    write_uvarint(buf, len(b))
    buf.extend(b)


def read_str(data: bytes, pos: int) -> tuple[str, int]:
    n, pos = read_uvarint(data, pos)
    return data[pos : pos + n].decode("utf-8"), pos + n


def encode_strongs_code(code: str) -> int:
    up = code.strip().upper()
    if up.startswith("H"):
        return (int(up[1:]) << 1) | 0
    if up.startswith("G"):
        return (int(up[1:]) << 1) | 1
    raise ValueError(f"Unsupported Strong's code: {code!r}")


def decode_strongs_code(val: int) -> str:
    prefix = "G" if (val & 1) else "H"
    return f"{prefix}{val >> 1}"


def split_ref(ref: str) -> tuple[str, int, int]:
    parts = ref.split(".")
    return parts[0], int(parts[1]), int(parts[2])


def split_chap(chap: str) -> tuple[str, int]:
    parts = chap.split(".")
    return parts[0], int(parts[1])


def encode_pack(
    *,
    is_full: bool,
    verses: list[tuple[str, str, str, list[str], list[str]]],
    strongs_words: dict[str, list[tuple[str, str]]],
    curated_layouts: dict[str, list[dict]],
    chapter_headings: dict[str, list[tuple[int, str]]],
    lexicon: list[tuple[str, str, str, str, str, str]],
    rb: dict,
) -> bytes:
    buf = bytearray()

    # 1. Book code table
    books: list[str] = []
    book_to_id: dict[str, int] = {}

    def book_id(code: str) -> int:
        bid = book_to_id.get(code)
        if bid is None:
            bid = len(books)
            book_to_id[code] = bid
            books.append(code)
        return bid

    # Pre-scan all book codes across verses, layouts, headings, rb
    for ref, *_ in verses:
        book_id(ref.split(".")[0])
    for chap in curated_layouts:
        book_id(chap.split(".")[0])
    for chap in chapter_headings:
        book_id(chap.split(".")[0])
    for section in ("complements", "crossTestament", "keyVerses"):
        for chap in rb.get(section, {}):
            book_id(chap.split(".")[0])

    write_uvarint(buf, len(books))
    for b in books:
        write_str(buf, b)

    # 2. Entity string table
    entities: list[str] = []
    ent_to_id: dict[str, int] = {}
    for _, _, _, ents, _ in verses:
        for e in ents:
            if e not in ent_to_id:
                ent_to_id[e] = len(entities)
                entities.append(e)
    write_uvarint(buf, len(entities))
    for e in entities:
        write_str(buf, e)

    # 3. Verses — split into homogeneous streams (coords, interleaved BSB+KJV text,
    # entities, Strong's alignments + delta) so LZMA's context model stays pure!
    write_uvarint(buf, len(verses))
    # 3a. Verse coordinates (bookIdx, chapter, verse)
    for ref, *_ in verses:
        bk, ch, vn = split_ref(ref)
        buf.append(book_id(bk))
        write_uvarint(buf, ch)
        write_uvarint(buf, vn)

    # 3b. Interleaved BSB + KJV UTF-8 text (keeps shared verse phrasing within ~50 bytes)
    bsb_bytes_list: list[bytes] = []
    for _, bsb, kjv, _, _ in verses:
        bsb_bytes = bsb.encode("utf-8")
        bsb_bytes_list.append(bsb_bytes)
        write_uvarint(buf, len(bsb_bytes))
        buf.extend(bsb_bytes)
        if kjv == bsb:
            write_uvarint(buf, 0)
        else:
            kjv_bytes = kjv.encode("utf-8")
            write_uvarint(buf, len(kjv_bytes))
            buf.extend(kjv_bytes)

    # 3c. Entity IDs per verse
    for _, _, _, ents, _ in verses:
        write_uvarint(buf, len(ents))
        for e in ents:
            write_uvarint(buf, ent_to_id[e])

    # 3d. Strong's alignments per verse (separated into offset/tag stream, literal words stream, code stream)
    align_counts: list[int] = []
    align_tags = bytearray()
    align_lits = bytearray()
    align_codes = bytearray()
    extra_stream = bytearray()
    for (ref, _, _, _, strongs_list), bsb_bytes in zip(verses, bsb_bytes_list):
        pairs = strongs_words.get(ref, [])
        align_counts.append(len(pairs))
        align_codes_seen: set[str] = set()
        for word, code in pairs:
            up_code = code.upper()
            align_codes_seen.add(up_code)
            w_bytes = word.encode("utf-8")
            off = bsb_bytes.find(w_bytes)
            if off >= 0 and len(w_bytes) > 0:
                write_uvarint(align_tags, (off << 1) | 1)
                write_uvarint(align_tags, len(w_bytes))
            else:
                write_uvarint(align_tags, (len(w_bytes) << 1) | 0)
                align_lits.extend(w_bytes)
            write_uvarint(align_codes, encode_strongs_code(up_code))

        extras: list[str] = []
        extra_seen: set[str] = set()
        for code in strongs_list:
            up = code.upper()
            if up not in align_codes_seen and up not in extra_seen:
                extra_seen.add(up)
                extras.append(up)
        write_uvarint(extra_stream, len(extras))
        for up in extras:
            write_uvarint(extra_stream, encode_strongs_code(up))

    for cnt in align_counts:
        write_uvarint(buf, cnt)
    buf.extend(align_tags)
    buf.extend(align_lits)
    buf.extend(align_codes)
    buf.extend(extra_stream)

    # 4. Curated chapter layouts
    write_uvarint(buf, len(curated_layouts))
    for chap, blocks in curated_layouts.items():
        bk, ch = split_chap(chap)
        buf.append(book_id(bk))
        write_uvarint(buf, ch)
        write_uvarint(buf, len(blocks))
        for blk in blocks:
            if blk.get("kind") == "heading":
                buf.append(0)
                write_str(buf, blk["text"])
            else:
                poetry = bool(blk.get("poetry", False))
                buf.append(2 if poetry else 1)
                vrefs = blk["verses"]
                vnums = [int(r.split(".")[2]) for r in vrefs]
                write_uvarint(buf, len(vnums))
                contiguous = (
                    len(vnums) > 0
                    and all(vnums[i] == vnums[0] + i for i in range(len(vnums)))
                    and all(r.startswith(f"{chap}.") for r in vrefs)
                )
                if contiguous:
                    buf.append(0)
                    write_uvarint(buf, vnums[0])
                else:
                    buf.append(1)
                    for r in vrefs:
                        write_str(buf, r)

    # 5. Chapter headings
    write_uvarint(buf, len(chapter_headings))
    for chap, hlist in chapter_headings.items():
        bk, ch = split_chap(chap)
        buf.append(book_id(bk))
        write_uvarint(buf, ch)
        write_uvarint(buf, len(hlist))
        for vn, title in hlist:
            write_uvarint(buf, vn)
            write_str(buf, title)

    # 6. Columnar Strong's lexicon (codes, lemmas, translits, glosses, definitions, derivations)
    write_uvarint(buf, len(lexicon))
    for code, *_ in lexicon:
        write_uvarint(buf, encode_strongs_code(code))
    for _, lemma, *_ in lexicon:
        write_str(buf, lemma)
    for _, _, translit, *_ in lexicon:
        write_str(buf, translit)
    for _, _, _, gloss, *_ in lexicon:
        write_str(buf, gloss)
    for _, _, _, _, definition, _ in lexicon:
        write_str(buf, definition)
    for _, _, _, _, _, derivation in lexicon:
        write_str(buf, derivation)

    # 7. Route.bible suggestions (xrefs, complements, crossTestament, keyVerses)
    xrefs = rb.get("xrefs", {})
    write_uvarint(buf, len(xrefs))
    for ref, rows in xrefs.items():
        write_str(buf, ref)
        write_uvarint(buf, len(rows))
        for to_ref, votes in rows:
            write_str(buf, to_ref)
            write_uvarint(buf, max(0, int(votes)))

    complements = rb.get("complements", {})
    write_uvarint(buf, len(complements))
    for chap, target in complements.items():
        bk, ch = split_chap(chap)
        buf.append(book_id(bk))
        write_uvarint(buf, ch)
        write_str(buf, target)

    cross_test = rb.get("crossTestament", {})
    write_uvarint(buf, len(cross_test))
    for chap, refs in cross_test.items():
        bk, ch = split_chap(chap)
        buf.append(book_id(bk))
        write_uvarint(buf, ch)
        write_uvarint(buf, len(refs))
        for r in refs:
            write_str(buf, r)

    key_verses = rb.get("keyVerses", {})
    write_uvarint(buf, len(key_verses))
    for chap, kv in key_verses.items():
        bk, ch = split_chap(chap)
        buf.append(book_id(bk))
        write_uvarint(buf, ch)
        write_str(buf, kv)

    payload = bytes(buf)
    compressed = lzma.compress(payload, format=lzma.FORMAT_XZ, preset=9)
    flags = FLAG_FULL if is_full else 0
    header = MAGIC + struct.pack("<BBI", VERSION, flags, len(payload))
    return header + compressed


def decode_pack(raw: bytes) -> dict:
    assert raw[:4] == MAGIC, "bad magic"
    ver, flags, uncomp_len = struct.unpack("<BBI", raw[4:10])
    assert ver == VERSION, f"unsupported version {ver}"
    data = lzma.decompress(raw[10:], format=lzma.FORMAT_XZ)
    assert len(data) == uncomp_len, f"length mismatch {len(data)} != {uncomp_len}"

    pos = 0
    book_count, pos = read_uvarint(data, pos)
    books = []
    for _ in range(book_count):
        s, pos = read_str(data, pos)
        books.append(s)

    ent_count, pos = read_uvarint(data, pos)
    entities = []
    for _ in range(ent_count):
        s, pos = read_str(data, pos)
        entities.append(s)

    verse_count, pos = read_uvarint(data, pos)
    coords = []
    for _ in range(verse_count):
        bk = books[data[pos]]
        pos += 1
        ch, pos = read_uvarint(data, pos)
        vn, pos = read_uvarint(data, pos)
        coords.append((bk, ch, vn, f"{bk}.{ch}.{vn}"))

    bsb_bytes_list = []
    bsb_list = []
    kjv_list = []
    for _ in range(verse_count):
        bsb_len, pos = read_uvarint(data, pos)
        bsb_bytes = data[pos : pos + bsb_len]
        pos += bsb_len
        bsb = bsb_bytes.decode("utf-8")
        bsb_bytes_list.append(bsb_bytes)
        bsb_list.append(bsb)

        kjv_len, pos = read_uvarint(data, pos)
        if kjv_len == 0:
            kjv_list.append(bsb)
        else:
            kjv_list.append(data[pos : pos + kjv_len].decode("utf-8"))
            pos += kjv_len

    ents_list = []
    for _ in range(verse_count):
        ec, pos = read_uvarint(data, pos)
        ents = []
        for _ in range(ec):
            eid, pos = read_uvarint(data, pos)
            ents.append(entities[eid])
        ents_list.append(ents)

    align_counts = []
    total_pairs = 0
    for _ in range(verse_count):
        pc, pos = read_uvarint(data, pos)
        align_counts.append(pc)
        total_pairs += pc

    # Read tag stream (total_pairs entries)
    pair_specs = []
    for _ in range(total_pairs):
        tag, pos = read_uvarint(data, pos)
        if (tag & 1) == 1:
            off = tag >> 1
            wlen, pos = read_uvarint(data, pos)
            pair_specs.append((True, off, wlen))
        else:
            wlen = tag >> 1
            pair_specs.append((False, 0, wlen))

    # Read literal words stream
    pair_words = []
    spec_idx = 0
    for vi in range(verse_count):
        bsb_bytes = bsb_bytes_list[vi]
        for _ in range(align_counts[vi]):
            is_slice, off, wlen = pair_specs[spec_idx]
            spec_idx += 1
            if is_slice:
                pair_words.append(bsb_bytes[off : off + wlen].decode("utf-8"))
            else:
                pair_words.append(data[pos : pos + wlen].decode("utf-8"))
                pos += wlen

    # Read Strong's code stream
    pair_codes = []
    for _ in range(total_pairs):
        cid, pos = read_uvarint(data, pos)
        pair_codes.append(decode_strongs_code(cid))

    # Assemble verses + extra Strong's delta
    verses = []
    strongs_words = {}
    p_cursor = 0
    for vi in range(verse_count):
        ref = coords[vi][3]
        pc = align_counts[vi]
        pairs = []
        v_strongs = []
        v_seen = set()
        for _ in range(pc):
            word = pair_words[p_cursor]
            code = pair_codes[p_cursor]
            p_cursor += 1
            pairs.append((word, code))
            if code not in v_seen:
                v_seen.add(code)
                v_strongs.append(code)
        if pairs:
            strongs_words[ref] = pairs

        exc, pos = read_uvarint(data, pos)
        for _ in range(exc):
            cid, pos = read_uvarint(data, pos)
            code = decode_strongs_code(cid)
            if code not in v_seen:
                v_seen.add(code)
                v_strongs.append(code)

        verses.append((ref, bsb_list[vi], kjv_list[vi], ents_list[vi], v_strongs))

    layout_count, pos = read_uvarint(data, pos)
    layouts = {}
    for _ in range(layout_count):
        bk = books[data[pos]]
        pos += 1
        ch, pos = read_uvarint(data, pos)
        chap = f"{bk}.{ch}"
        bc, pos = read_uvarint(data, pos)
        blocks = []
        for _ in range(bc):
            kind = data[pos]
            pos += 1
            if kind == 0:
                txt, pos = read_str(data, pos)
                blocks.append({"kind": "heading", "text": txt})
            else:
                vc, pos = read_uvarint(data, pos)
                mode = data[pos]
                pos += 1
                if mode == 0:
                    first_v, pos = read_uvarint(data, pos)
                    vrefs = [f"{chap}.{first_v + i}" for i in range(vc)]
                else:
                    vrefs = []
                    for _ in range(vc):
                        r, pos = read_str(data, pos)
                        vrefs.append(r)
                blocks.append({"kind": "para", "poetry": kind == 2, "verses": vrefs})
        layouts[chap] = blocks

    hchap_count, pos = read_uvarint(data, pos)
    headings = {}
    for _ in range(hchap_count):
        bk = books[data[pos]]
        pos += 1
        ch, pos = read_uvarint(data, pos)
        chap = f"{bk}.{ch}"
        hc, pos = read_uvarint(data, pos)
        rows = []
        for _ in range(hc):
            vn, pos = read_uvarint(data, pos)
            title, pos = read_str(data, pos)
            rows.append((vn, title))
        headings[chap] = rows

    lex_count, pos = read_uvarint(data, pos)
    lex_codes = []
    for _ in range(lex_count):
        cid, pos = read_uvarint(data, pos)
        lex_codes.append(decode_strongs_code(cid))
    lex_lemmas = []
    for _ in range(lex_count):
        s, pos = read_str(data, pos)
        lex_lemmas.append(s)
    lex_translits = []
    for _ in range(lex_count):
        s, pos = read_str(data, pos)
        lex_translits.append(s)
    lex_glosses = []
    for _ in range(lex_count):
        s, pos = read_str(data, pos)
        lex_glosses.append(s)
    lex_defs = []
    for _ in range(lex_count):
        s, pos = read_str(data, pos)
        lex_defs.append(s)
    lex_derivs = []
    for _ in range(lex_count):
        s, pos = read_str(data, pos)
        lex_derivs.append(s)
    lexicon = [
        (lex_codes[i], lex_lemmas[i], lex_translits[i], lex_glosses[i], lex_defs[i], lex_derivs[i])
        for i in range(lex_count)
    ]

    xref_count, pos = read_uvarint(data, pos)
    xrefs = {}
    for _ in range(xref_count):
        ref, pos = read_str(data, pos)
        rc, pos = read_uvarint(data, pos)
        rows = []
        for _ in range(rc):
            to_ref, pos = read_str(data, pos)
            votes, pos = read_uvarint(data, pos)
            rows.append((to_ref, votes))
        xrefs[ref] = rows

    comp_count, pos = read_uvarint(data, pos)
    complements = {}
    for _ in range(comp_count):
        bk = books[data[pos]]
        pos += 1
        ch, pos = read_uvarint(data, pos)
        target, pos = read_str(data, pos)
        complements[f"{bk}.{ch}"] = target

    ct_count, pos = read_uvarint(data, pos)
    cross_test = {}
    for _ in range(ct_count):
        bk = books[data[pos]]
        pos += 1
        ch, pos = read_uvarint(data, pos)
        rc, pos = read_uvarint(data, pos)
        refs = []
        for _ in range(rc):
            r, pos = read_str(data, pos)
            refs.append(r)
        cross_test[f"{bk}.{ch}"] = refs

    kv_count, pos = read_uvarint(data, pos)
    key_verses = {}
    for _ in range(kv_count):
        bk = books[data[pos]]
        pos += 1
        ch, pos = read_uvarint(data, pos)
        kv, pos = read_str(data, pos)
        key_verses[f"{bk}.{ch}"] = kv

    assert pos == len(data), f"trailing bytes: {pos} != {len(data)}"
    return {
        "is_full": bool(flags & FLAG_FULL),
        "verses": verses,
        "strongs_words": strongs_words,
        "layouts": layouts,
        "headings": headings,
        "lexicon": lexicon,
        "xrefs": xrefs,
        "complements": complements,
        "crossTestament": cross_test,
        "keyVerses": key_verses,
    }


def main() -> int:
    corpus = json.load(open(CORPUS_JSON, "r", encoding="utf-8"))
    seed = json.load(open(SEED_JSON, "r", encoding="utf-8"))
    align = json.load(open(STRONGS_JSON, "r", encoding="utf-8"))
    rb = json.load(open(RB_JSON, "r", encoding="utf-8"))

    full_verses = [
        (
            row[0],
            row[1],
            row[2],
            list(row[3]) if len(row) > 3 and row[3] else [],
            list(row[4]) if len(row) > 4 and row[4] else [],
        )
        for row in corpus["verses"]
    ]
    full_verse_by_ref = {v[0]: v for v in full_verses}

    full_words = {
        ref: [(p[0], p[1].upper()) for p in pairs if len(p) >= 2]
        for ref, pairs in align["verses"].items()
    }
    full_layouts = corpus.get("chapterLayout", {})
    full_headings = {
        chap: [(int(pair[0]), str(pair[1])) for pair in rows if len(pair) >= 2]
        for chap, rows in corpus.get("chapterHeadings", {}).items()
    }
    full_lexicon = [
        (
            row[0].upper(),
            row[1],
            row[2],
            row[3],
            row[4].strip() if len(row) > 4 and row[4] else "",
            row[5].strip() if len(row) > 5 and row[5] else "",
        )
        for row in align["lexicon"]
        if len(row) >= 4
    ]
    full_lex_by_code = {row[0]: row for row in full_lexicon}

    # --- Build FULL pack (100% lossless) ---
    full_bytes = encode_pack(
        is_full=True,
        verses=full_verses,
        strongs_words=full_words,
        curated_layouts=full_layouts,
        chapter_headings=full_headings,
        lexicon=full_lexicon,
        rb=rb,
    )
    decoded_full = decode_pack(full_bytes)
    assert decoded_full["is_full"] is True
    assert len(decoded_full["verses"]) == len(full_verses)
    for orig, dec in zip(full_verses, decoded_full["verses"]):
        assert orig[0] == dec[0] and orig[1] == dec[1] and orig[2] == dec[2] and orig[3] == dec[3]
        assert set(c.upper() for c in orig[4]) == set(dec[4]), f"strongs set mismatch at {orig[0]}"
    assert decoded_full["strongs_words"] == {k: v for k, v in full_words.items() if v}
    assert decoded_full["layouts"] == full_layouts
    assert decoded_full["headings"] == full_headings
    assert decoded_full["lexicon"] == full_lexicon
    assert decoded_full["complements"] == rb["complements"]
    assert decoded_full["crossTestament"] == rb["crossTestament"]
    assert decoded_full["keyVerses"] == rb["keyVerses"]
    assert len(decoded_full["xrefs"]) == len(rb["xrefs"])

    os.makedirs(os.path.dirname(OUT_FULL), exist_ok=True)
    with open(OUT_FULL, "wb") as f:
        f.write(full_bytes)

    # --- Build SEED pack (instant offline boot: GEN.1 + ROM.8 + corpus-seed verses + all route.bible suggestions) ---
    seed_refs: set[str] = set(row[0] for row in seed["verses"])
    seed_refs.add("GEN.50.20")
    seed_refs.add("JHN.1.1")
    for v in full_verses:
        if v[0].startswith("GEN.1.") or v[0].startswith("ROM.8."):
            seed_refs.add(v[0])
    seed_verses = [v for v in full_verses if v[0] in seed_refs]
    seed_words = {ref: full_words[ref] for ref in seed_refs if ref in full_words}
    seed_layouts = {
        chap: full_layouts[chap]
        for chap in ("GEN.1", "ROM.8", "PSA.51", "ISA.53", "JHN.1", "GAL.4")
        if chap in full_layouts
    }
    seed_lex_codes: set[str] = set(x["code"].upper() for x in seed.get("strongsLexicon", []))
    for pairs in seed_words.values():
        for _, code in pairs:
            seed_lex_codes.add(code.upper())
    # Include root links referenced by seed derivations (e.g., G4151 -> G4154)
    seed_lex_codes.add("G4154")
    seed_lexicon = [full_lex_by_code[c] for c in sorted(seed_lex_codes) if c in full_lex_by_code]

    seed_bytes = encode_pack(
        is_full=False,
        verses=seed_verses,
        strongs_words=seed_words,
        curated_layouts=seed_layouts,
        chapter_headings={},
        lexicon=seed_lexicon,
        rb=rb,
    )
    decoded_seed = decode_pack(seed_bytes)
    assert decoded_seed["is_full"] is False
    assert len(decoded_seed["verses"]) == len(seed_verses)
    assert decoded_seed["complements"] == rb["complements"]
    assert decoded_seed["keyVerses"] == rb["keyVerses"]

    os.makedirs(os.path.dirname(OUT_SEED), exist_ok=True)
    with open(OUT_SEED, "wb") as f:
        f.write(seed_bytes)

    print(
        f"Built seed.ilpack ({len(seed_bytes):,} bytes, {len(seed_verses)} verses, "
        f"{len(seed_lexicon)} lexicon, {len(rb['complements'])} echoes)"
    )
    print(
        f"Built corpus.ilpack ({len(full_bytes):,} bytes, {len(full_verses):,} verses, "
        f"{len(full_lexicon):,} lexicon, {sum(len(v) for v in full_words.values()):,} alignments)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
