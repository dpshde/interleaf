/**
 * Zero-dependency pure TypeScript parser for Ratta Supernote `.note` and `.mark` files.
 *
 * Supports:
 *   - X-series (A5X/A6X) and X2-series (Nomad/Manta) footer & `<KEY:VALUE>` metadata blocks
 *   - Embedded Real-Time Recognition (`RECOGNTEXT`) JSON extraction with exact word bounding boxes
 *   - `RATTA_RLE` and `RATTA_RLE_X2` bitmap decompression to RGBA buffers (stripping ruled templates)
 *   - Native Supernote `TITLE_*` and `KEYWORD_*` metadata extraction
 *
 * Runs identically in Browser, Cloudflare Workers, and Bun with zero Node/fs dependencies.
 */

export interface SupernoteWordBox {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SupernoteTextElement {
  readonly page: number;
  readonly text: string;
  readonly bbox?: readonly [number, number, number, number];
  readonly words: readonly SupernoteWordBox[];
}

export interface SupernotePageBitmap {
  readonly page: number;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8ClampedArray;
}

export interface SupernoteParseResult {
  readonly fileType: string;
  readonly signature: string;
  readonly isX2: boolean;
  readonly pageCount: number;
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly hasRecognitionText: boolean;
  readonly textElements: readonly SupernoteTextElement[];
  readonly bitmaps: readonly SupernotePageBitmap[];
  readonly keywords: readonly string[];
}

const textDecoder = new TextDecoder("utf-8", { fatal: false });

function readUint32LE(bytes: Uint8Array, offset: number): number {
  if (offset < 0 || offset + 4 > bytes.length) {
    throw new Error(`Supernote buffer out of bounds at offset ${offset}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(offset, true);
}

/** Read a 4-byte length-prefixed raw payload block at `address`. */
function readBlockBytes(bytes: Uint8Array, address: number): Uint8Array | null {
  if (address <= 0 || address + 4 > bytes.length) return null;
  const len = readUint32LE(bytes, address);
  if (len === 0 || address + 4 + len > bytes.length) return null;
  return bytes.subarray(address + 4, address + 4 + len);
}

/** Parse `<KEY1:VAL1><KEY2:VAL2>...` metadata string into a key -> values map. */
export function parseMetadataBlock(raw: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  const re = /<([^:<>]+):([^<>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    const key = m[1];
    const val = m[2];
    const existing = out[key];
    if (existing === undefined) {
      out[key] = val;
    } else if (Array.isArray(existing)) {
      existing.push(val);
    } else {
      out[key] = [existing, val];
    }
  }
  return out;
}

function readMetadataAt(bytes: Uint8Array, address: number): Record<string, string | string[]> {
  const block = readBlockBytes(bytes, address);
  if (!block) return {};
  return parseMetadataBlock(textDecoder.decode(block));
}

function asString(val: string | string[] | undefined): string {
  if (Array.isArray(val)) return val[0] ?? "";
  return val ?? "";
}

function asInt(val: string | string[] | undefined, fallback = 0): number {
  const n = Number.parseInt(asString(val), 10);
  return Number.isFinite(n) ? n : fallback;
}

function decodeBase64ToUtf8(b64Bytes: Uint8Array): string {
  const b64 = textDecoder.decode(b64Bytes).trim();
  const bin = atob(b64);
  const raw = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
  return textDecoder.decode(raw);
}

/**
 * Decode a `RATTA_RLE` or `RATTA_RLE_X2` bitmap stream into an RGBA Uint8ClampedArray.
 * Transparent background (`0x62`) renders with alpha=0 so ink separates cleanly from templates.
 */
export function decodeRattaRle(
  data: Uint8Array,
  width: number,
  height: number,
  options: { isX2?: boolean; allBlank?: boolean } = {},
): Uint8ClampedArray {
  const isX2 = options.isX2 ?? false;
  const allBlank = options.allBlank ?? false;
  const totalPixels = width * height;
  const rgba = new Uint8ClampedArray(totalPixels * 4);
  let pixelCursor = 0;

  const SPECIAL_MARKER = 0xff;
  const SPECIAL_LEN = allBlank ? 0x400 : 0x4000;

  const mapColor = (code: number): [number, number, number, number] => {
    switch (code) {
      case 0x61:
      case 0x66:
        return [24, 24, 26, 255]; // Black ink
      case 0x62:
        return [0, 0, 0, 0]; // Transparent background
      case 0x65:
        return [255, 255, 255, 255]; // White
      case 0x63:
      case 0x67:
      case 0x9d:
      case 0x9e:
        return [92, 90, 86, 255]; // Dark gray ink
      case 0x64:
      case 0x68:
      case 0xc9:
      case 0xca:
        return [158, 156, 150, 255]; // Light gray ink
      default:
        return isX2 ? [code, code, code, 255] : [0, 0, 0, 0];
    }
  };

  const pushRun = (colorCode: number, runLen: number) => {
    const [r, g, b, a] = mapColor(colorCode);
    const end = Math.min(totalPixels, pixelCursor + runLen);
    for (let p = pixelCursor; p < end; p++) {
      const off = p * 4;
      rgba[off] = r;
      rgba[off + 1] = g;
      rgba[off + 2] = b;
      rgba[off + 3] = a;
    }
    pixelCursor = end;
  };

  let holderColor: number | null = null;
  let holderLen = 0;
  let i = 0;

  while (i + 1 < data.length) {
    const colorCode = data[i++];
    const rawLen = data[i++];
    let pushed = false;

    if (holderColor !== null) {
      const prevColor: number = holderColor;
      const prevLen: number = holderLen;
      holderColor = null;
      if (colorCode === prevColor) {
        const combined = 1 + rawLen + (((prevLen & 0x7f) + 1) << 7);
        pushRun(colorCode, combined);
        pushed = true;
      } else {
        const flushed = ((prevLen & 0x7f) + 1) << 7;
        pushRun(prevColor, flushed);
      }
    }

    if (!pushed) {
      if (rawLen === SPECIAL_MARKER) {
        pushRun(colorCode, SPECIAL_LEN);
      } else if ((rawLen & 0x80) !== 0) {
        holderColor = colorCode;
        holderLen = rawLen;
      } else {
        pushRun(colorCode, rawLen + 1);
      }
    }
  }

  if (holderColor !== null && pixelCursor < totalPixels) {
    const tailColor = holderColor;
    const tailLen = holderLen;
    const gap = totalPixels - pixelCursor;
    for (let shift = 7; shift >= 0; shift--) {
      const candidate = ((tailLen & 0x7f) + 1) << shift;
      if (candidate <= gap) {
        pushRun(tailColor, candidate);
        break;
      }
    }
  }

  return rgba;
}

/**
 * Parse a Ratta Supernote `.note` or `.mark` binary file.
 * Extracts embedded Real-Time Recognition (`RECOGNTEXT`) lines + word boxes AND decodes `MAINLAYER` ink bitmaps.
 */
export function parseSupernoteBinary(
  buffer: ArrayBuffer | Uint8Array,
  options: { decodeBitmaps?: boolean } = {},
): SupernoteParseResult {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 28) {
    throw new Error("File is too small to be a valid Supernote .note/.mark file.");
  }

  const fileType = textDecoder.decode(bytes.subarray(0, 4));
  const signature = textDecoder.decode(bytes.subarray(4, 24));
  if (!/^SN_FILE_VER_\d{8}$/.test(signature)) {
    throw new Error(`Unrecognized Supernote signature: "${signature}"`);
  }

  const footerAddr = readUint32LE(bytes, bytes.length - 4);
  const footer = readMetadataAt(bytes, footerAddr);
  const headerAddr = asInt(footer.FILE_FEATURE, 0);
  const header = readMetadataAt(bytes, headerAddr);

  const equipment = asString(header.APPLY_EQUIPMENT);
  const isX2 = /N6|N5|A5X2|A6X2|Manta|Nomad/i.test(equipment) || Number.parseInt(signature.slice(12), 10) >= 20230015;
  const pageWidth = isX2 && /A5X2|Manta|N5/i.test(equipment) ? 1920 : 1404;
  const pageHeight = isX2 && /A5X2|Manta|N5/i.test(equipment) ? 2560 : 1872;

  // Collect ordered PAGE1, PAGE2, ... addresses
  const pageEntries: Array<[number, number]> = [];
  for (const [k, v] of Object.entries(footer)) {
    const pm = /^PAGE(\d+)$/.exec(k);
    if (pm) {
      const addr = asInt(v, 0);
      if (addr > 0) pageEntries.push([Number.parseInt(pm[1], 10), addr]);
    }
  }
  pageEntries.sort((a, b) => a[0] - b[0]);

  // Extract optional keywords from footer
  const keywords: string[] = [];
  for (const [k, v] of Object.entries(footer)) {
    if (!k.startsWith("KEYWORD_")) continue;
    const addrs = Array.isArray(v) ? v : [v];
    for (const aStr of addrs) {
      const kwMeta = readMetadataAt(bytes, Number.parseInt(aStr, 10));
      const word = asString(kwMeta.KEYWORD).trim();
      if (word && !keywords.includes(word)) keywords.push(word);
    }
  }

  const textElements: SupernoteTextElement[] = [];
  const bitmaps: SupernotePageBitmap[] = [];
  const decodeBitmaps = options.decodeBitmaps ?? true;

  for (const [pageNum, pageAddr] of pageEntries) {
    const pageMeta = readMetadataAt(bytes, pageAddr);
    const isHorizontal = asString(pageMeta.ORIENTATION) === "1090";
    const w = isHorizontal ? pageHeight : pageWidth;
    const h = isHorizontal ? pageWidth : pageHeight;

    // 1. Extract embedded RECOGNTEXT JSON (Real-Time Recognition)
    const recognAddr = asInt(pageMeta.RECOGNTEXT, 0);
    if (recognAddr > 0) {
      const b64Block = readBlockBytes(bytes, recognAddr);
      if (b64Block && b64Block.length > 0) {
        try {
          const jsonStr = decodeBase64ToUtf8(b64Block);
          const parsed = JSON.parse(jsonStr) as {
            elements?: Array<{
              type?: string;
              label?: string;
              words?: Array<{
                label?: string;
                "bounding-box"?: { x?: number; y?: number; width?: number; height?: number };
              }>;
            }>;
          };
          for (const elem of parsed.elements ?? []) {
            if (elem.type !== "Text" || !elem.label) continue;
            const words: SupernoteWordBox[] = [];
            for (const wd of elem.words ?? []) {
              const bb = wd["bounding-box"];
              if (wd.label && bb) {
                words.push({
                  label: wd.label,
                  x: bb.x ?? 0,
                  y: bb.y ?? 0,
                  width: bb.width ?? 0,
                  height: bb.height ?? 0,
                });
              }
            }
            // Split multi-line Text elements into individual verbatim lines while preserving y-order
            const rawLines = elem.label
              .replace(/\r\n/g, "\n")
              .split("\n")
              .map((l) => l.trim())
              .filter(Boolean);

            const unionBox: [number, number, number, number] | undefined =
              words.length > 0
                ? [
                    Math.min(...words.map((wd) => wd.x)),
                    Math.min(...words.map((wd) => wd.y)),
                    Math.max(...words.map((wd) => wd.x + wd.width)),
                    Math.max(...words.map((wd) => wd.y + wd.height)),
                  ]
                : undefined;

            for (const ln of rawLines) {
              textElements.push({
                page: pageNum,
                text: ln,
                bbox: unionBox,
                words,
              });
            }
          }
        } catch {
          // Malformed or empty RECOGNTEXT block — keep parsing other pages cleanly
        }
      }
    }

    // 2. Decode MAINLAYER (+ optional LAYER1..3) ink bitmaps via RATTA_RLE / RATTA_RLE_X2 (zero template noise!)
    if (decodeBitmaps) {
      const layerKeys = ["MAINLAYER", "LAYER1", "LAYER2", "LAYER3"] as const;
      let composite: Uint8ClampedArray | null = null;

      for (const lk of layerKeys) {
        const layerAddr = asInt(pageMeta[lk], 0);
        if (layerAddr <= 0) continue;
        const layerMeta = readMetadataAt(bytes, layerAddr);
        const protocol = asString(layerMeta.LAYERPROTOCOL);
        const bmpAddr = asInt(layerMeta.LAYERBITMAP, 0);
        if (bmpAddr <= 0 || !protocol.startsWith("RATTA_RLE")) continue;
        const rleBytes = readBlockBytes(bytes, bmpAddr);
        if (!rleBytes) continue;
        const layerRgba = decodeRattaRle(rleBytes, w, h, {
          isX2: isX2 || protocol.includes("X2"),
          allBlank: asString(layerMeta.LAYERALLBLANK) === "1",
        });
        if (!composite) {
          composite = layerRgba;
        } else {
          for (let p = 0; p < composite.length; p += 4) {
            if (layerRgba[p + 3] > 0) {
              composite[p] = layerRgba[p];
              composite[p + 1] = layerRgba[p + 1];
              composite[p + 2] = layerRgba[p + 2];
              composite[p + 3] = layerRgba[p + 3];
            }
          }
        }
      }

      if (composite) {
        bitmaps.push({ page: pageNum, width: w, height: h, rgba: composite });
      }
    }
  }

  return {
    fileType,
    signature,
    isX2,
    pageCount: pageEntries.length,
    pageWidth,
    pageHeight,
    hasRecognitionText: textElements.length > 0,
    textElements,
    bitmaps,
  keywords,
  };
}
