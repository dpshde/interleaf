/**
 * Zero-dependency ISO/IEC 15948 PNG `iTXt` chunk writer and reader for embedding
 * plain UTF-8 `.leaf` study data inside every engraved Interleaf PNG card.
 *
 * One artifact serves both humans (inline image readable in any viewer forever)
 * and Interleaf / plain-text tools (lossless `.leaf` round-trip via drag-and-drop).
 */

import { crc32 } from "./zip";

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const ITXT_TYPE = new Uint8Array([0x69, 0x54, 0x58, 0x74]); // "iTXt"
const KEYWORD = "interleaf";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 24) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) return false;
  }
  return true;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function writeUint32BE(out: Uint8Array, offset: number, val: number): void {
  out[offset] = (val >>> 24) & 0xff;
  out[offset + 1] = (val >>> 16) & 0xff;
  out[offset + 2] = (val >>> 8) & 0xff;
  out[offset + 3] = val & 0xff;
}

function buildItxtChunk(keyword: string, text: string): Uint8Array {
  const kwBytes = encoder.encode(keyword);
  const textBytes = encoder.encode(text);
  // keyword + NUL + compressionFlag(0) + compressionMethod(0) + lang("") + NUL + transKw("") + NUL + text
  const dataLen = kwBytes.length + 5 + textBytes.length;
  const chunk = new Uint8Array(12 + dataLen);

  writeUint32BE(chunk, 0, dataLen);
  chunk.set(ITXT_TYPE, 4);
  chunk.set(kwBytes, 8);
  let p = 8 + kwBytes.length;
  chunk[p++] = 0; // end of keyword
  chunk[p++] = 0; // uncompressed UTF-8
  chunk[p++] = 0; // compression method 0
  chunk[p++] = 0; // empty language tag
  chunk[p++] = 0; // empty translated keyword
  chunk.set(textBytes, p);

  const crc = crc32(chunk.subarray(4, 8 + dataLen));
  writeUint32BE(chunk, 8 + dataLen, crc);
  return chunk;
}

function isInterleafItxtData(data: Uint8Array): boolean {
  if (data.length < KEYWORD.length + 5) return false;
  for (let i = 0; i < KEYWORD.length; i++) {
    if (data[i] !== KEYWORD.charCodeAt(i)) return false;
  }
  return data[KEYWORD.length] === 0;
}

/**
 * Inserts an uncompressed UTF-8 PNG `iTXt` chunk (`keyword = "interleaf"`) immediately
 * before `IEND`. Returns original bytes unchanged if input is not a valid PNG or text is empty.
 */
export function embedLeafInPng(pngBytes: Uint8Array, leafText: string): Uint8Array {
  if (!leafText.trim() || !hasPngSignature(pngBytes)) return pngBytes;

  const parts: Uint8Array[] = [pngBytes.subarray(0, 8)];
  const newChunk = buildItxtChunk(KEYWORD, leafText);
  let inserted = false;
  let offset = 8;

  while (offset + 12 <= pngBytes.length) {
    const len = readUint32BE(pngBytes, offset);
    const total = 12 + len;
    if (offset + total > pngBytes.length) return pngBytes;

    const t0 = pngBytes[offset + 4];
    const t1 = pngBytes[offset + 5];
    const t2 = pngBytes[offset + 6];
    const t3 = pngBytes[offset + 7];

    // Replace any existing Interleaf iTXt chunk cleanly (idempotent)
    const isItxt = t0 === 0x69 && t1 === 0x54 && t2 === 0x58 && t3 === 0x74;
    if (isItxt && isInterleafItxtData(pngBytes.subarray(offset + 8, offset + 8 + len))) {
      offset += total;
      continue;
    }

    // Insert right before IEND
    const isIend = t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44;
    if (isIend && !inserted) {
      parts.push(newChunk);
      inserted = true;
    }
    parts.push(pngBytes.subarray(offset, offset + total));
    offset += total;
    if (isIend) break;
  }

  if (!inserted) return pngBytes;
  const totalLen = parts.reduce((acc, p) => acc + p.length, 0);
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

/** Extracts an embedded UTF-8 `.leaf` document from a PNG `iTXt` chunk, if present. */
export function extractLeafFromPng(pngBytes: Uint8Array): string | null {
  if (!hasPngSignature(pngBytes)) return null;

  let offset = 8;
  while (offset + 12 <= pngBytes.length) {
    const len = readUint32BE(pngBytes, offset);
    const total = 12 + len;
    if (offset + total > pngBytes.length) return null;

    const t0 = pngBytes[offset + 4];
    const t1 = pngBytes[offset + 5];
    const t2 = pngBytes[offset + 6];
    const t3 = pngBytes[offset + 7];

    if (t0 === 0x69 && t1 === 0x54 && t2 === 0x58 && t3 === 0x74) {
      const data = pngBytes.subarray(offset + 8, offset + 8 + len);
      if (isInterleafItxtData(data)) {
        const compFlag = data[KEYWORD.length + 1];
        if (compFlag !== 0) return null;
        // Skip compression method (1 byte), then NUL-terminated language tag & translated keyword
        let p = KEYWORD.length + 3;
        while (p < data.length && data[p] !== 0) p++;
        p++; // skip NUL after language tag
        while (p < data.length && data[p] !== 0) p++;
        p++; // skip NUL after translated keyword
        if (p <= data.length) {
          const text = decoder.decode(data.subarray(p));
          return text.trim().length > 0 ? text : null;
        }
      }
    }
    if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44) break;
    offset += total;
  }

  return null;
}
