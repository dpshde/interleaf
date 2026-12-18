/**
 * Zero-dependency decoder for Interleaf's deterministic binary corpus archive (`ILPK` v1).
 *
 * Matches `scripts/build-ios-corpus-pack.py` and `ios/Interleaf/Core/BibleCorpus.swift`.
 * On Web, `/pack/corpus-web.ilpack` is served with native HTTP `Content-Encoding: br`
 * (pre-compressed Brotli-11 at build time), so the browser transparently decompresses the
 * payload into `[10-byte ILPK header][uncompressed binary streams]` with 0 KB of JS
 * decompression overhead.
 */

import type { ChapterBlock, StrongsEntry, VerseEntry } from "./bible";

export interface DecodedIlpack {
  readonly isFull: boolean;
  readonly verses: VerseEntry[];
  readonly strongsWords: Record<string, ReadonlyArray<readonly [string, string]>>;
  readonly resolveStrongsWords?: (ref: string) => ReadonlyArray<readonly [string, string]> | undefined;
  readonly chapterLayout: Record<string, ChapterBlock[]>;
  readonly chapterHeadings: Record<string, ReadonlyArray<readonly [number, string]>>;
  readonly lexicon: StrongsEntry[];
  readonly xrefs: Record<string, ReadonlyArray<readonly [string, number]>>;
  readonly complements: Record<string, string>;
  readonly crossTestament: Record<string, readonly string[]>;
  readonly keyVerses: Record<string, string>;
}

export interface DecodeIlpackOptions {
  /** Skip eagerly materializing 263k `[word, code]` tuples; resolve per-verse on demand via `resolveStrongsWords`. */
  readonly lazyStrongsWords?: boolean;
}

const ILPK_VERSION = 1;
const FLAG_FULL = 1;

const strongsCodeCache: string[] = [];

function decodeStrongsCode(val: number): string {
  let cached = strongsCodeCache[val];
  if (cached !== undefined) return cached;
  cached = `${(val & 1) === 1 ? "G" : "H"}${val >>> 1}`;
  strongsCodeCache[val] = cached;
  return cached;
}

/**
 * Decodes an uncompressed `ILPK` v1 payload preceded by its 10-byte header
 * (`"ILPK"`, u8 version=1, u8 flags, u32 LE uncompressed byte length).
 */
export function decodeIlpackRaw(bytes: Uint8Array, options?: DecodeIlpackOptions): DecodedIlpack {
  const lazyStrongs = options?.lazyStrongsWords === true;
  if (bytes.length < 10) {
    throw new Error("ILPK: truncated header");
  }
  if (
    bytes[0] !== 0x49 || // I
    bytes[1] !== 0x4c || // L
    bytes[2] !== 0x50 || // P
    bytes[3] !== 0x4b // K
  ) {
    throw new Error("ILPK: invalid magic");
  }
  const version = bytes[4];
  if (version !== ILPK_VERSION) {
    throw new Error(`ILPK: unsupported version ${version}`);
  }
  const flags = bytes[5];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const expectedLen = view.getUint32(6, true);
  const data = bytes.subarray(10);
  if (data.length !== expectedLen) {
    throw new Error(`ILPK: length mismatch (${data.length} != ${expectedLen})`);
  }

  const decoder = new TextDecoder("utf-8");
  let pos = 0;

  function readUvarint(): number {
    let shift = 0;
    let result = 0;
    while (true) {
      if (pos >= data.length) throw new Error("ILPK: truncated varint");
      const b = data[pos++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
  }

  function readByte(): number {
    if (pos >= data.length) throw new Error("ILPK: unexpected EOF");
    return data[pos++];
  }

  function readStr(): string {
    const n = readUvarint();
    if (pos + n > data.length) throw new Error("ILPK: truncated string");
    if (n === 0) return "";
    const s = decoder.decode(data.subarray(pos, pos + n));
    pos += n;
    return s;
  }

  // 1. Book code table
  const bookCount = readUvarint();
  const books: string[] = new Array(bookCount);
  for (let i = 0; i < bookCount; i++) {
    books[i] = readStr();
  }

  // 2. Entity string table
  const entCount = readUvarint();
  const entities: string[] = new Array(entCount);
  for (let i = 0; i < entCount; i++) {
    entities[i] = readStr();
  }

  // 3. Verses
  const verseCount = readUvarint();
  const vBooks: string[] = new Array(verseCount);
  const vChapters = new Uint16Array(verseCount);
  const vNums = new Uint16Array(verseCount);
  const vRefs: string[] = new Array(verseCount);
  for (let i = 0; i < verseCount; i++) {
    const bk = books[readByte()];
    const ch = readUvarint();
    const vn = readUvarint();
    vBooks[i] = bk;
    vChapters[i] = ch;
    vNums[i] = vn;
    vRefs[i] = `${bk}.${ch}.${vn}`;
  }

  // 3b. Interleaved BSB + KJV UTF-8 text
  const bsbStarts = new Uint32Array(verseCount);
  const bsbIsAscii = new Uint8Array(verseCount);
  const bsbList: string[] = new Array(verseCount);
  const kjvList: string[] = new Array(verseCount);
  for (let i = 0; i < verseCount; i++) {
    const bsbLen = readUvarint();
    if (pos + bsbLen > data.length) throw new Error("ILPK: truncated BSB text");
    bsbStarts[i] = pos;
    const bsb = bsbLen === 0 ? "" : decoder.decode(data.subarray(pos, pos + bsbLen));
    // For valid UTF-8, decoded UTF-16 length === byte length iff every byte is < 0x80 (pure ASCII)
    bsbIsAscii[i] = bsb.length === bsbLen ? 1 : 0;
    pos += bsbLen;
    bsbList[i] = bsb;

    const kjvLen = readUvarint();
    if (kjvLen === 0) {
      kjvList[i] = bsb;
    } else {
      if (pos + kjvLen > data.length) throw new Error("ILPK: truncated KJV text");
      kjvList[i] = decoder.decode(data.subarray(pos, pos + kjvLen));
      pos += kjvLen;
    }
  }

  // 3c. Entity IDs per verse
  const vEnts: string[][] = new Array(verseCount);
  for (let i = 0; i < verseCount; i++) {
    const ec = readUvarint();
    if (ec === 0) {
      vEnts[i] = [];
    } else {
      const list: string[] = new Array(ec);
      for (let j = 0; j < ec; j++) {
        list[j] = entities[readUvarint()];
      }
      vEnts[i] = list;
    }
  }

  // 3d. Strong's alignments per verse
  const alignCounts = new Uint16Array(verseCount);
  let totalPairs = 0;
  for (let i = 0; i < verseCount; i++) {
    const pc = readUvarint();
    alignCounts[i] = pc;
    totalPairs += pc;
  }

  const pairIsSlice = new Uint8Array(totalPairs);
  const pairOff = new Uint32Array(totalPairs);
  const pairLen = new Uint16Array(totalPairs);
  for (let i = 0; i < totalPairs; i++) {
    const tag = readUvarint();
    if ((tag & 1) === 1) {
      pairIsSlice[i] = 1;
      pairOff[i] = tag >>> 1;
      pairLen[i] = readUvarint();
    } else {
      pairIsSlice[i] = 0;
      pairLen[i] = tag >>> 1;
    }
  }

  const pairLitOff = lazyStrongs ? new Uint32Array(totalPairs) : null;
  const pairWords: string[] | null = lazyStrongs ? null : new Array(totalPairs);
  let specIdx = 0;
  for (let vi = 0; vi < verseCount; vi++) {
    const bsbBase = bsbStarts[vi];
    const bsbAscii = bsbIsAscii[vi] === 1;
    const bsbStr = bsbList[vi];
    const pc = alignCounts[vi];
    for (let k = 0; k < pc; k++) {
      const wlen = pairLen[specIdx];
      if (pairIsSlice[specIdx] === 1) {
        if (!lazyStrongs) {
          if (bsbAscii) {
            const off = pairOff[specIdx];
            pairWords![specIdx] = bsbStr.slice(off, off + wlen);
          } else {
            const start = bsbBase + pairOff[specIdx];
            pairWords![specIdx] = decoder.decode(data.subarray(start, start + wlen));
          }
        }
      } else {
        if (pos + wlen > data.length) throw new Error("ILPK: truncated align literal");
        if (lazyStrongs) {
          pairLitOff![specIdx] = pos;
        } else {
          pairWords![specIdx] = wlen === 0 ? "" : decoder.decode(data.subarray(pos, pos + wlen));
        }
        pos += wlen;
      }
      specIdx++;
    }
  }

  const pairCodes: string[] = new Array(totalPairs);
  for (let i = 0; i < totalPairs; i++) {
    pairCodes[i] = decodeStrongsCode(readUvarint());
  }

  // Assemble verses + Strong's word pairs + extra Strong's delta
  const verses: VerseEntry[] = new Array(verseCount);
  const strongsWords: Record<string, ReadonlyArray<readonly [string, string]>> = {};
  const versePairStarts = lazyStrongs ? new Uint32Array(verseCount) : null;
  const verseIndexByRef = lazyStrongs ? new Map<string, number>() : null;
  let pCursor = 0;
  for (let vi = 0; vi < verseCount; vi++) {
    const ref = vRefs[vi];
    const pc = alignCounts[vi];
    const vStrongs: string[] = [];
    if (pc > 0) {
      if (lazyStrongs) {
        versePairStarts![vi] = pCursor;
        verseIndexByRef!.set(ref, vi);
        for (let k = 0; k < pc; k++) {
          const code = pairCodes[pCursor++];
          if (vStrongs.indexOf(code) === -1) {
            vStrongs.push(code);
          }
        }
      } else {
        const pairs: Array<readonly [string, string]> = new Array(pc);
        for (let k = 0; k < pc; k++) {
          const word = pairWords![pCursor];
          const code = pairCodes[pCursor];
          pCursor++;
          pairs[k] = [word, code];
          if (vStrongs.indexOf(code) === -1) {
            vStrongs.push(code);
          }
        }
        strongsWords[ref] = pairs;
      }
    }

    const exc = readUvarint();
    if (exc > 0) {
      for (let k = 0; k < exc; k++) {
        const code = decodeStrongsCode(readUvarint());
        if (vStrongs.indexOf(code) === -1) {
          vStrongs.push(code);
        }
      }
    }

    verses[vi] = {
      ref,
      book: vBooks[vi],
      chapter: vChapters[vi],
      verse: vNums[vi],
      text: { BSB: bsbList[vi], KJV: kjvList[vi] },
      entities: vEnts[vi],
      strongs: vStrongs,
    };
  }

  const resolveStrongsWords = lazyStrongs
    ? (ref: string): ReadonlyArray<readonly [string, string]> | undefined => {
        const vi = verseIndexByRef!.get(ref);
        if (vi === undefined) return undefined;
        const pc = alignCounts[vi];
        if (pc === 0) return [];
        const startCursor = versePairStarts![vi];
        const bsbBase = bsbStarts[vi];
        const bsbAscii = bsbIsAscii[vi] === 1;
        const bsbStr = bsbList[vi];
        const pairs: Array<readonly [string, string]> = new Array(pc);
        for (let k = 0; k < pc; k++) {
          const idx = startCursor + k;
          const wlen = pairLen[idx];
          let word: string;
          if (pairIsSlice[idx] === 1) {
            if (bsbAscii) {
              const off = pairOff[idx];
              word = bsbStr.slice(off, off + wlen);
            } else {
              const s = bsbBase + pairOff[idx];
              word = decoder.decode(data.subarray(s, s + wlen));
            }
          } else {
            const s = pairLitOff![idx];
            word = wlen === 0 ? "" : decoder.decode(data.subarray(s, s + wlen));
          }
          pairs[k] = [word, pairCodes[idx]];
        }
        return pairs;
      }
    : undefined;

  // 4. Curated chapter layouts
  const layoutCount = readUvarint();
  const chapterLayout: Record<string, ChapterBlock[]> = {};
  for (let i = 0; i < layoutCount; i++) {
    const bk = books[readByte()];
    const ch = readUvarint();
    const chap = `${bk}.${ch}`;
    const bc = readUvarint();
    const blocks: ChapterBlock[] = new Array(bc);
    for (let j = 0; j < bc; j++) {
      const kind = readByte();
      if (kind === 0) {
        blocks[j] = { kind: "heading", text: readStr() };
      } else {
        const vc = readUvarint();
        const mode = readByte();
        const vrefs: string[] = new Array(vc);
        if (mode === 0) {
          const firstV = readUvarint();
          for (let k = 0; k < vc; k++) {
            vrefs[k] = `${chap}.${firstV + k}`;
          }
        } else {
          for (let k = 0; k < vc; k++) {
            vrefs[k] = readStr();
          }
        }
        blocks[j] = { kind: "para", poetry: kind === 2, verses: vrefs };
      }
    }
    chapterLayout[chap] = blocks;
  }

  // 5. Chapter headings
  const hChapCount = readUvarint();
  const chapterHeadings: Record<string, ReadonlyArray<readonly [number, string]>> = {};
  for (let i = 0; i < hChapCount; i++) {
    const bk = books[readByte()];
    const ch = readUvarint();
    const chap = `${bk}.${ch}`;
    const hc = readUvarint();
    const rows: Array<readonly [number, string]> = new Array(hc);
    for (let j = 0; j < hc; j++) {
      const vn = readUvarint();
      const title = readStr();
      rows[j] = [vn, title];
    }
    chapterHeadings[chap] = rows;
  }

  // 6. Columnar Strong's lexicon
  const lexCount = readUvarint();
  const lexCodes: string[] = new Array(lexCount);
  for (let i = 0; i < lexCount; i++) lexCodes[i] = decodeStrongsCode(readUvarint());
  const lexLemmas: string[] = new Array(lexCount);
  for (let i = 0; i < lexCount; i++) lexLemmas[i] = readStr();
  const lexTranslits: string[] = new Array(lexCount);
  for (let i = 0; i < lexCount; i++) lexTranslits[i] = readStr();
  const lexGlosses: string[] = new Array(lexCount);
  for (let i = 0; i < lexCount; i++) lexGlosses[i] = readStr();
  const lexDefs: string[] = new Array(lexCount);
  for (let i = 0; i < lexCount; i++) lexDefs[i] = readStr();
  const lexDerivs: string[] = new Array(lexCount);
  for (let i = 0; i < lexCount; i++) lexDerivs[i] = readStr();

  const lexicon: StrongsEntry[] = new Array(lexCount);
  for (let i = 0; i < lexCount; i++) {
    const def = lexDefs[i];
    const deriv = lexDerivs[i];
    lexicon[i] = {
      code: lexCodes[i],
      lemma: lexLemmas[i],
      translit: lexTranslits[i],
      gloss: lexGlosses[i],
      ...(def ? { definition: def } : {}),
      ...(deriv ? { derivation: deriv } : {}),
    };
  }

  // 7. Route.bible suggestions (xrefs, complements, crossTestament, keyVerses)
  const xrefCount = readUvarint();
  const xrefs: Record<string, ReadonlyArray<readonly [string, number]>> = {};
  for (let i = 0; i < xrefCount; i++) {
    const ref = readStr();
    const rc = readUvarint();
    const rows: Array<readonly [string, number]> = new Array(rc);
    for (let j = 0; j < rc; j++) {
      const toRef = readStr();
      const votes = readUvarint();
      rows[j] = [toRef, votes];
    }
    xrefs[ref] = rows;
  }

  const compCount = readUvarint();
  const complements: Record<string, string> = {};
  for (let i = 0; i < compCount; i++) {
    const bk = books[readByte()];
    const ch = readUvarint();
    complements[`${bk}.${ch}`] = readStr();
  }

  const ctCount = readUvarint();
  const crossTestament: Record<string, readonly string[]> = {};
  for (let i = 0; i < ctCount; i++) {
    const bk = books[readByte()];
    const ch = readUvarint();
    const rc = readUvarint();
    const refs: string[] = new Array(rc);
    for (let j = 0; j < rc; j++) {
      refs[j] = readStr();
    }
    crossTestament[`${bk}.${ch}`] = refs;
  }

  const kvCount = readUvarint();
  const keyVerses: Record<string, string> = {};
  for (let i = 0; i < kvCount; i++) {
    const bk = books[readByte()];
    const ch = readUvarint();
    keyVerses[`${bk}.${ch}`] = readStr();
  }

  if (pos !== data.length) {
    throw new Error(`ILPK: trailing bytes (${pos} != ${data.length})`);
  }

  return {
    isFull: (flags & FLAG_FULL) !== 0,
    verses,
    strongsWords,
    resolveStrongsWords,
    chapterLayout,
    chapterHeadings,
    lexicon,
    xrefs,
    complements,
    crossTestament,
    keyVerses,
  };
}
