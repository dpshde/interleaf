import { describe, expect, test } from "bun:test";
import { decodeRattaRle, parseSupernoteBinary } from "../src/core/supernote.js";

/** Helper to assemble a spec-conformant synthetic Supernote `.note` binary for testing. */
function buildSyntheticSupernote(options: {
  isX2?: boolean;
  recognJson?: Record<string, unknown> | null;
  rlePayload?: Uint8Array;
  keyword?: string;
}): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let cursor = 0;

  const pushRaw = (bytes: Uint8Array): number => {
    const start = cursor;
    chunks.push(bytes);
    cursor += bytes.length;
    return start;
  };

  const pushBlock = (payload: Uint8Array): number => {
    const start = cursor;
    const lenBuf = new Uint8Array(4);
    new DataView(lenBuf.buffer).setUint32(0, payload.length, true);
    chunks.push(lenBuf, payload);
    cursor += 4 + payload.length;
    return start;
  };

  const sig = options.isX2 ? "noteSN_FILE_VER_20230015" : "noteSN_FILE_VER_20220011";
  pushRaw(enc.encode(sig));

  const headerAddr = pushBlock(
    enc.encode(
      `<APPLY_EQUIPMENT:${options.isX2 ? "N6" : "A5X"}><FILE_TYPE:NOTE><ORIGINAL_STYLE:style_white>`,
    ),
  );

  const rleBytes = options.rlePayload ?? new Uint8Array([0x61, 0x03, 0x62, 0x05]);
  const bmpAddr = pushBlock(rleBytes);
  const mainLayerAddr = pushBlock(
    enc.encode(
      `<LAYERTYPE:NOTE><LAYERPROTOCOL:${options.isX2 ? "RATTA_RLE_X2" : "RATTA_RLE"}><LAYERBITMAP:${bmpAddr}><LAYERALLBLANK:0>`,
    ),
  );

  let recognAddr = 0;
  if (options.recognJson) {
    const b64 = btoa(JSON.stringify(options.recognJson));
    recognAddr = pushBlock(enc.encode(b64));
  }

  let kwAddr = 0;
  if (options.keyword) {
    kwAddr = pushBlock(enc.encode(`<KEYWORD:${options.keyword}>`));
  }

  const page1Addr = pushBlock(
    enc.encode(`<MAINLAYER:${mainLayerAddr}><RECOGNTEXT:${recognAddr}><ORIENTATION:1000>`),
  );

  const footerStr =
    `<FILE_FEATURE:${headerAddr}><PAGE1:${page1Addr}>` +
    (kwAddr > 0 ? `<KEYWORD_00010001:${kwAddr}>` : "");
  const footerAddr = pushBlock(enc.encode(footerStr));

  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(0, footerAddr, true);
  pushRaw(tail);

  const total = new Uint8Array(cursor);
  let off = 0;
  for (const c of chunks) {
    total.set(c, off);
    off += c.length;
  }
  return total;
}

describe("Supernote zero-dependency .note/.mark parser", () => {
  test("decodes RATTA_RLE runs, extended 0x80 high-bit runs, and X2 grayscale codes", () => {
    // 4 black pixels (0x61, 0x03) + 6 transparent pixels (0x62, 0x05) + 2 dark-gray X2 (0x9d, 0x01) = 12 pixels
    const rle = new Uint8Array([0x61, 0x03, 0x62, 0x05, 0x9d, 0x01]);
    const rgba = decodeRattaRle(rle, 4, 3, { isX2: true });
    expect(rgba.length).toBe(12 * 4);
    // Pixel 0..3: black ink (alpha 255)
    expect(rgba[0]).toBe(24);
    expect(rgba[3]).toBe(255);
    // Pixel 4..9: transparent background (alpha 0)
    expect(rgba[4 * 4 + 3]).toBe(0);
    expect(rgba[9 * 4 + 3]).toBe(0);
    // Pixel 10..11: X2 dark gray (alpha 255)
    expect(rgba[10 * 4]).toBe(92);
    expect(rgba[10 * 4 + 3]).toBe(255);

    // Extended high-bit run: (0x61, 0x80) followed by (0x61, 0x02) -> 1 + 2 + ((0 + 1) << 7) = 131 black pixels
    const ext = new Uint8Array([0x61, 0x80, 0x61, 0x02]);
    const extRgba = decodeRattaRle(ext, 131, 1, { isX2: false });
    expect(extRgba[0 * 4 + 3]).toBe(255);
    expect(extRgba[130 * 4 + 3]).toBe(255);
  });

  test("extracts RECOGNTEXT lines, word bounding boxes, keywords, and ink layer from X2 .note", () => {
    const buf = buildSyntheticSupernote({
      isX2: true,
      keyword: "justification",
      recognJson: {
        elements: [
          {
            type: "Text",
            label: "Romans 8:1\nNo condemnation in Christ",
            words: [
              { label: "Romans", "bounding-box": { x: 100, y: 120, width: 120, height: 40 } },
              { label: "8:1", "bounding-box": { x: 230, y: 120, width: 60, height: 40 } },
            ],
          },
        ],
      },
    });

    const parsed = parseSupernoteBinary(buf, { decodeBitmaps: true });
    expect(parsed.fileType).toBe("note");
    expect(parsed.isX2).toBe(true);
    expect(parsed.pageCount).toBe(1);
    expect(parsed.hasRecognitionText).toBe(true);
    expect(parsed.keywords).toEqual(["justification"]);
    expect(parsed.textElements.map((e) => e.text)).toEqual([
      "Romans 8:1",
      "No condemnation in Christ",
    ]);
    expect(parsed.textElements[0].bbox).toEqual([100, 120, 290, 160]);
    expect(parsed.bitmaps).toHaveLength(1);
    expect(parsed.bitmaps[0].width).toBe(1404);
    expect(parsed.bitmaps[0].height).toBe(1872);
  });

  test("gracefully detects standard non-RTR .note files without RECOGNTEXT", () => {
    const buf = buildSyntheticSupernote({ isX2: false, recognJson: null });
    const parsed = parseSupernoteBinary(buf, { decodeBitmaps: true });
    expect(parsed.hasRecognitionText).toBe(false);
    expect(parsed.textElements).toHaveLength(0);
    expect(parsed.bitmaps).toHaveLength(1);
  });
});
