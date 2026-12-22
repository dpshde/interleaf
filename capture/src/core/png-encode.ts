/**
 * Zero-dependency RGBA -> PNG encoder for Cloudflare Workers & browsers (no Canvas DOM required).
 * Composites transparent strokes onto crisp white paper (`#FFFFFF`) so Supernote `RATTA_RLE`
 * handwriting bitmaps can be sent directly to Vision OCR inside a stateless Worker.
 */

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.byteLength;
  const out = new Uint8Array(12 + len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + len));
  view.setUint32(8 + len, crc, false);
  return out;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** RFC 1950/1951 stored-block zlib stream fallback when `CompressionStream` is unavailable (e.g. Bun 1.2). */
function zlibStored(input: Uint8Array): Uint8Array {
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(input.byteLength / MAX_BLOCK));
  const out = new Uint8Array(2 + blockCount * 5 + input.byteLength + 4);
  out[0] = 0x78; // CMF: deflate, 32K window
  out[1] = 0x01; // FLG: no dict, check bits valid
  let off = 2;
  let pos = 0;
  for (let b = 0; b < blockCount; b++) {
    const len = Math.min(MAX_BLOCK, input.byteLength - pos);
    const isFinal = b === blockCount - 1 ? 1 : 0;
    out[off++] = isFinal; // BFINAL=isFinal, BTYPE=00 (stored)
    out[off++] = len & 0xff;
    out[off++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[off++] = nlen & 0xff;
    out[off++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(input.subarray(pos, pos + len), off);
      off += len;
      pos += len;
    }
  }
  const sum = adler32(input);
  new DataView(out.buffer).setUint32(off, sum, false);
  return out;
}

async function zlibDeflate(input: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "undefined") {
    return zlibStored(input);
  }
  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  writer.write(copy).catch(() => {});
  writer.close().catch(() => {});
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Encode an RGBA pixel buffer (optionally downscaling to `maxSide` via nearest-area sampling)
 * into a standard 8-bit grayscale PNG (`colorType=0`) composited onto white `#FFFFFF`.
 */
export async function encodeRgbaToGrayscalePng(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options: { maxSide?: number } = {},
): Promise<Uint8Array> {
  const maxSide = options.maxSide ?? 1600;
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    throw new Error("Invalid RGBA buffer dimensions for PNG encoding.");
  }

  const scale = Math.min(1, maxSide / Math.max(width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  const raw = new Uint8Array(outH * (1 + outW));

  for (let y = 0; y < outH; y++) {
    const sy = Math.min(height - 1, Math.floor((y * height) / outH));
    const rowOff = y * (1 + outW);
    raw[rowOff] = 0; // filter type None
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(width - 1, Math.floor((x * width) / outW));
      const p = (sy * width + sx) * 4;
      const a = rgba[p + 3]! / 255;
      // Alpha-composite onto white paper background and convert to luminance
      const r = rgba[p]! * a + 255 * (1 - a);
      const g = rgba[p + 1]! * a + 255 * (1 - a);
      const b = rgba[p + 2]! * a + 255 * (1 - a);
      raw[rowOff + 1 + x] = Math.max(0, Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, outW, false);
  ihdrView.setUint32(4, outH, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0; // deflate compression
  ihdr[11] = 0; // standard filtering
  ihdr[12] = 0; // non-interlaced

  const idatData = await zlibDeflate(raw);
  const cIhdr = makeChunk("IHDR", ihdr);
  const cIdat = makeChunk("IDAT", idatData);
  const cIend = makeChunk("IEND", new Uint8Array(0));

  const png = new Uint8Array(PNG_SIG.length + cIhdr.length + cIdat.length + cIend.length);
  let off = 0;
  png.set(PNG_SIG, off);
  off += PNG_SIG.length;
  png.set(cIhdr, off);
  off += cIhdr.length;
  png.set(cIdat, off);
  off += cIdat.length;
  png.set(cIend, off);
  return png;
}
