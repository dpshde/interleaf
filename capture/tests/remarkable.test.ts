import { describe, expect, test } from "bun:test";
import { parseRemarkableRmdoc, parseRemarkableText } from "../src/core/remarkable.js";

/** Build a valid minimal uncompressed (STORE) ZIP buffer for `.rmdoc` testing. */
function buildStoredZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;
  let count = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = enc.encode(name);
    const data = typeof content === "string" ? enc.encode(content) : content;

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, data);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true); // STORE
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    cdParts.push(cdh);

    offset += lfh.length + data.length;
    count++;
  }

  const cdSize = cdParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = new Uint8Array(offset + cdSize + eocd.length);
  let p = 0;
  for (const part of [...localParts, ...cdParts, eocd]) {
    total.set(part, p);
    p += part.length;
  }
  return total;
}

describe("reMarkable .rmdoc & text parser", () => {
  test("parses converted reMarkable Markdown/text cleanly", () => {
    const res = parseRemarkableText("Romans 8:1\n---\nNo condemnation in Christ\ncf. Rom 5:1\n");
    expect(res.lines).toEqual(["Romans 8:1", "No condemnation in Christ", "cf. Rom 5:1"]);
  });

  test("reads .rmdoc ZIP metadata, page count, raw .rm stroke pages, and text sidecars", async () => {
    const zip = buildStoredZip({
      "abc.metadata": JSON.stringify({ visibleName: "Romans 8 Study" }),
      "abc.content": JSON.stringify({ pageCount: 2, pages: ["p1", "p2"] }),
      "abc/p1.rm": new Uint8Array([1, 2, 3, 4]),
      "abc/p2.rm": new Uint8Array([5, 6, 7, 8]),
      "abc/notes.txt": "Romans 8:28\nAll things work together for good\n",
    });

    const parsed = await parseRemarkableRmdoc(zip, "romans.rmdoc");
    expect(parsed.title).toBe("Romans 8 Study");
    expect(parsed.pageCount).toBe(2);
    expect(parsed.hasRawStrokePages).toBe(true);
    expect(parsed.rawStrokePageCount).toBe(2);
    expect(parsed.lines).toEqual(["Romans 8:28", "All things work together for good"]);
  });
});
