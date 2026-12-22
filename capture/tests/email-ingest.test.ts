import { Database } from "bun:sqlite";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import {
  makeEmailIngestToken,
  makeToken,
  newUserId,
  parseEmailIngestAddress,
  sha256Hex,
} from "../../worker/auth/clients.js";
import type {
  DurableObjectNamespaceLike,
  DurableObjectStubLike,
  SqlStorageLike,
} from "../../worker/auth/types.js";
import workerDefault from "../../worker/index.js";
import { UserLeafEngine } from "../../worker/user-leaf.js";
import { setWorkerWasmInstanceForTest } from "../../worker/wasm.js";
import {
  cleanEmailBodyText,
  decodeRfc2047,
  extractEmbeddedPdfJpegs,
  htmlToPlainText,
  parseEmailSubject,
  parseMimeEmail,
} from "../src/core/email-mime.js";
import { classifySupportedFile } from "../src/core/file-input.js";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import { encodeRgbaToGrayscalePng } from "../src/core/png-encode.js";
import type { CaptureEnv } from "../worker/auth.js";
import type { InboundEmailMessageLike } from "../worker/email-ingest.js";
import { handleCaptureEmail, handleCaptureFetch, ingestRawEmail } from "../worker/index.js";

const wasmBytes = fs.readFileSync(
  path.resolve(import.meta.dir, "../../packages/interleaf/interleaf_wasm.wasm"),
);
const engine = getSyncInterleaf(wasmBytes);
setWorkerWasmInstanceForTest(new WebAssembly.Module(wasmBytes));

function createSqlAdapter(): SqlStorageLike {
  const db = new Database(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const stmt = db.query(query);
      const trimmed = query.trim().toUpperCase();
      if (trimmed.startsWith("SELECT") || trimmed.includes("RETURNING")) {
        return { toArray: () => stmt.all(...(bindings as never[])) as Record<string, unknown>[] };
      }
      stmt.run(...(bindings as never[]));
      return { toArray: () => [] };
    },
  };
}

/**
 * Spin up a real in-memory Interleaf Vault Worker (`worker/index.ts` + `UserLeafEngine` SQLite + WASM)
 * wired as `env.VAULT` for full end-to-end Capture <-> Vault integration tests.
 */
async function createRealVaultHarness(displayName = "Dylan") {
  const userId = newUserId();
  const broadcasts: Array<{ rev: number; leafRev: number; leafSource: string; originClientId?: string | null }> = [];
  const engines = new Map<string, UserLeafEngine>();

  const ns: DurableObjectNamespaceLike = {
    idFromName(name: string) {
      return name;
    },
    get(id: unknown): DurableObjectStubLike {
      const key = String(id);
      let eng = engines.get(key);
      if (!eng) {
        eng = new UserLeafEngine({
          sql: createSqlAdapter(),
          broadcast: ({ rev, leafRev, snapshot, originClientId }) => {
            broadcasts.push({ rev, leafRev, leafSource: snapshot.leafSource, originClientId });
          },
        });
        engines.set(key, eng);
      }
      return {
        fetch: (req) => eng!.fetch(req),
      };
    },
  };

  // Seed an owner session token directly inside the user's UserLeafDO
  const stub = ns.get(ns.idFromName(userId));
  const tok = makeToken(userId);
  const secretHash = await sha256Hex(tok.secret);
  const initRes = await stub.fetch(
    new Request("https://account.route.bible/_internal/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId,
        secretHash,
        scopes: ["*"],
        clientId: "interleaf",
        ttlSec: 3600,
        name: displayName,
      }),
    }),
  );
  if (!initRes.ok) throw new Error(`Failed to seed owner token: ${initRes.status}`);
  const ownerToken = tok.raw;

  // Minimal D1 stub so `asAuthEnv(env)` activates authenticated routes cleanly
  const mockDb = {
    prepare: () => ({
      bind: () => ({ first: async () => null, run: async () => ({ success: true }), all: async () => ({ results: [] }) }),
      first: async () => null,
      run: async () => ({ success: true }),
      all: async () => ({ results: [] }),
    }),
    batch: async () => [],
  };

  const vaultEnv = {
    ASSETS: { fetch: async () => new Response("Not Found", { status: 404 }) },
    DB: mockDb,
    USER_LEAFS: ns,
  };

  const fetcher = {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input);
      return workerDefault.fetch(req, vaultEnv as never);
    },
  } as unknown as Fetcher;

  const getLeaf = async (): Promise<string> => {
    const res = await fetcher.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        headers: { authorization: `Bearer ${ownerToken}` },
      }),
    );
    return res.text();
  };

  return { userId, ownerToken, fetcher, broadcasts, getLeaf };
}

function buildSyntheticSupernote(options: { recognText?: string | null }): Uint8Array {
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

  pushRaw(enc.encode("noteSN_FILE_VER_20230015"));
  const headerAddr = pushBlock(enc.encode("<APPLY_EQUIPMENT:N6><FILE_TYPE:NOTE><ORIGINAL_STYLE:style_white>"));
  // Small ink strokes on blank background
  const bmpAddr = pushBlock(new Uint8Array([0x61, 0x10, 0x62, 0x20]));
  const mainLayerAddr = pushBlock(
    enc.encode(`<LAYERTYPE:NOTE><LAYERPROTOCOL:RATTA_RLE_X2><LAYERBITMAP:${bmpAddr}><LAYERALLBLANK:0>`),
  );
  const recognAddr = options.recognText
    ? pushBlock(
        enc.encode(
          toBase64(
            enc.encode(
              JSON.stringify({
                elements: [{ type: "Text", label: options.recognText, words: [] }],
              }),
            ),
          ),
        ),
      )
    : 0;
  const page1Addr = pushBlock(
    enc.encode(`<MAINLAYER:${mainLayerAddr}><RECOGNTEXT:${recognAddr}><ORIENTATION:1000>`),
  );
  const footerAddr = pushBlock(enc.encode(`<FILE_FEATURE:${headerAddr}><PAGE1:${page1Addr}>`));
  const tail = new Uint8Array(4);
  new DataView(tail.buffer).setUint32(0, footerAddr, true);
  pushRaw(tail);

  const out = new Uint8Array(cursor);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function makeInboundMessage(rawEml: string, to: string, from = "my@remarkable.com"): {
  message: InboundEmailMessageLike;
  getRejectedReason: () => string | null;
} {
  let rejectedReason: string | null = null;
  const bytes = new TextEncoder().encode(rawEml);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  return {
    message: {
      from,
      to,
      headers: new Headers(),
      raw: stream,
      rawSize: bytes.byteLength,
      setReject(reason: string) {
        rejectedReason = reason;
      },
    },
    getRejectedReason: () => rejectedReason,
  };
}

describe("Base32 RFC 5321 email ingest capability tokens", () => {
  test("round-trips 16-byte userId losslessly, survives MTA uppercasing, and extracts +tag", () => {
    const uid = newUserId();
    const tok = makeEmailIngestToken(uid);
    expect(tok.raw.length).toBe(56);
    expect(tok.raw.length).toBeLessThanOrEqual(64);
    expect(tok.userId).toBe(uid);

    const parsedLower = parseEmailIngestAddress(`${tok.raw}@in.example.test`);
    expect(parsedLower?.token.userId).toBe(uid);
    expect(parsedLower?.token.secret).toBe(tok.secret);
    expect(parsedLower?.tag).toBeNull();
    expect(parsedLower?.domain).toBe("in.example.test");

    // Simulate Exchange/reMarkable case-folding + display name + subaddress tag
    const parsedUpper = parseEmailIngestAddress(
      `"Interleaf Study" <${tok.raw.toUpperCase()}+Sermon_Notes@IN.EXAMPLE.TEST>`,
    );
    expect(parsedUpper?.token.userId).toBe(uid);
    expect(parsedUpper?.token.raw).toBe(tok.raw);
    expect(parsedUpper?.tag).toBe("#sermon_notes");
    expect(parsedUpper?.domain).toBe("in.example.test");

    expect(parseEmailIngestAddress("random@in.example.test")).toBeNull();
    expect(parseEmailIngestAddress("in1.short.bad@in.example.test")).toBeNull();
  });
});

describe("Zero-dependency MIME parser and pure-TS PNG encoder", () => {
  test("decodes RFC 2047 headers, multipart/alternative HTML, forwarded notes, and strips device footers", () => {
    const raw = [
      "From: Dylan <dylan@example.com>",
      "To: in1.test@in.example.test",
      "Subject: Fwd: =?UTF-8?B?Um9tYW5zIDgg4oCUIFN1bmRheSAjc2VybW9u?=",
      "Date: Mon, 21 Dec 2026 14:30:00 +0000",
      "Message-ID: <abc123@mail.example.com>",
      'Content-Type: multipart/alternative; boundary="b1"',
      "",
      "--b1",
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "<html><head><style>body{color:black}</style></head><body>",
      "<p>---------- Forwarded message ---------</p>",
      "<p>From: Pastor &lt;pastor@church.org&gt;<br>Subject: Romans 8</p>",
      "<p>Forensic acquittal in Christ &mdash; no condemnation.</p>",
      "<ul><li>Echoes John 3:18</li></ul>",
      "<p>Sent from my reMarkable</p>",
      "</body></html>",
      "--b1--",
    ].join("\r\n");

    const parsed = parseMimeEmail(raw);
    expect(decodeRfc2047("=?UTF-8?Q?Romans_8=3A1?=")).toBe("Romans 8:1");
    expect(parsed.cleanedSubject).toBe("Romans 8 — Sunday");
    expect(parsed.subjectTags).toEqual(["#sermon"]);
    expect(parsed.messageId).toBe("abc123@mail.example.com");
    expect(parsed.dateIso).toBe("2026-12-21");
    expect(parsed.cleanedBody).toContain("Forensic acquittal in Christ");
    expect(parsed.cleanedBody).toContain("- Echoes John 3:18");
    expect(parsed.cleanedBody).not.toContain("Sent from my reMarkable");
    expect(parsed.cleanedBody).not.toContain("Forwarded message");
  });

  test("strips reply tails and RFC 3676 signature blocks without touching real prose", () => {
    const body = [
      "Romans 8:28 anchors suffering in God's purpose.",
      "",
      "On Sun, Dec 20, 2026 at 9:00 AM Alice <alice@example.com> wrote:",
      "> Thanks for sharing!",
      "-- ",
      "Dylan Shade",
    ].join("\n");
    const cleaned = cleanEmailBodyText(body);
    expect(cleaned).toBe("Romans 8:28 anchors suffering in God's purpose.");
    expect(htmlToPlainText("<div>Line 1<br>Line 2</div>")).toBe("Line 1\nLine 2");
    expect(parseEmailSubject("Re: Fwd: Psalm 23 #prayer #comfort")).toEqual({
      cleanedSubject: "Psalm 23",
      tags: ["#prayer", "#comfort"],
    });
    expect(classifySupportedFile({ name: "sermon.eml", type: "message/rfc822" })).toBe("email");

    // Apple Mail style forward with top heading + quoted forwarded headers/body preserves forwarded note prose
    const appleForward = [
      "Romans 8",
      "",
      "Begin forwarded message:",
      "> From: Pastor Mark <pastor@church.org>",
      "> Subject: Sunday Notes",
      "> ",
      "> Forensic acquittal shifts Paul out of ch. 7 into union with Christ.",
      "> Sent from my iPhone",
    ].join("\n");
    const cleanedForward = cleanEmailBodyText(appleForward);
    expect(cleanedForward).toContain("Romans 8");
    expect(cleanedForward).toContain("Forensic acquittal shifts Paul out of ch. 7 into union with Christ.");
    expect(cleanedForward).not.toContain("Pastor Mark");
    expect(cleanedForward).not.toContain("Sent from my iPhone");

    // UTF-8 string AND bytes inputs must decode RFC 6532 subjects + Greek/Hebrew/curly quotes identically
    const utf8Raw =
      "From: Dylan <dylan@example.com>\r\nSubject: Romans 8 — πνεῦμα (חֶסֶד)\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n“No condemnation” (πνεῦμα / חֶסֶד) — Romans 8:1.\r\n";
    const fromStr = parseMimeEmail(utf8Raw);
    const fromBytes = parseMimeEmail(new TextEncoder().encode(utf8Raw));
    expect(fromStr.subject).toBe("Romans 8 — πνεῦμα (חֶסֶד)");
    expect(fromBytes.subject).toBe("Romans 8 — πνεῦμα (חֶסֶד)");
    expect(fromStr.cleanedBody).toBe("“No condemnation” (πνεῦμα / חֶסֶד) — Romans 8:1.");
    expect(fromBytes.cleanedBody).toBe("“No condemnation” (πνεῦμα / חֶסֶד) — Romans 8:1.");

    // Typographic HTML entities, signature-only reMarkable bodies, and Outlook reply dividers
    expect(htmlToPlainText("<p>Romans 8:1 &ldquo;no condemnation&rdquo; &mdash; grace&hellip;</p>")).toBe(
      "Romans 8:1 \u201cno condemnation\u201d \u2014 grace\u2026",
    );
    expect(cleanEmailBodyText("Sent from my reMarkable\n\n-- \nDylan")).toBe("");
    expect(
      cleanEmailBodyText("Romans 8:28 holds firm.\n\n________________________________\nFrom: Someone\nSent: Monday"),
    ).toBe("Romans 8:28 holds firm.");
  });

  test("encodes RGBA strokes into a valid grayscale PNG and inspects embedded PDF JPEGs (EXIF-safe)", async () => {
    // 4x2 RGBA buffer: 2 black ink pixels + 6 transparent background pixels
    const rgba = new Uint8ClampedArray(4 * 2 * 4);
    rgba[0] = 20;
    rgba[1] = 20;
    rgba[2] = 20;
    rgba[3] = 255;
    const png = await encodeRgbaToGrayscalePng(rgba, 4, 2);
    // PNG magic signature
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const sigStr = new TextDecoder("latin1").decode(png);
    expect(sigStr).toContain("IHDR");
    expect(sigStr).toContain("IDAT");
    expect(sigStr).toContain("IEND");

    // Vector-only PDF has 0 embedded JPEGs
    const vectorPdf = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF");
    expect(extractEmbeddedPdfJpegs(vectorPdf)).toHaveLength(0);

    // Scanned PDF containing a valid JPEG with an APP1 EXIF segment carrying an inner thumbnail FF D9
    const exifBodyLen = 16; // includes inner FF D9 thumbnail marker
    const scanDataLen = 2500;
    const jpegWithExif = new Uint8Array(2 + 2 + 2 + exifBodyLen + 2 + 2 + 4 + scanDataLen + 2);
    let p = 0;
    jpegWithExif[p++] = 0xff;
    jpegWithExif[p++] = 0xd8; // SOI
    jpegWithExif[p++] = 0xff;
    jpegWithExif[p++] = 0xe1; // APP1 EXIF
    jpegWithExif[p++] = 0x00;
    jpegWithExif[p++] = 2 + exifBodyLen;
    jpegWithExif[p + 4] = 0xff;
    jpegWithExif[p + 5] = 0xd9; // inner thumbnail EOI — must NOT truncate outer JPEG
    p += exifBodyLen;
    jpegWithExif[p++] = 0xff;
    jpegWithExif[p++] = 0xda; // SOS
    jpegWithExif[p++] = 0x00;
    jpegWithExif[p++] = 6; // SOS header len
    p += 4;
    p += scanDataLen;
    jpegWithExif[p++] = 0xff;
    jpegWithExif[p++] = 0xd9; // true outer EOI

    const scannedPdf = new Uint8Array(vectorPdf.length + jpegWithExif.length);
    scannedPdf.set(vectorPdf, 0);
    scannedPdf.set(jpegWithExif, vectorPdf.length);
    const extracted = extractEmbeddedPdfJpegs(scannedPdf);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]!.byteLength).toBe(jpegWithExif.byteLength);
  });
});

describe("End-to-end Email-to-.leaf prototype (Capture Worker <-> Real UserLeafDO + WASM)", () => {
  test("full lifecycle: enable, ingest text/PNG/Supernote/audio, dedup retry, simulate, rotate, disable", async () => {
    const vault = await createRealVaultHarness("Dylan");
    let aiCalls = 0;

    const mockAi = {
      async run(model: string, input: { messages?: Array<{ content: unknown }> }): Promise<unknown> {
        aiCalls++;
        if (model.includes("whisper")) {
          return { text: "Psalm 23:1 The Lord is my shepherd, I lack nothing." };
        }
        const content = input?.messages?.[0]?.content;
        // Vision OCR calls pass an array of `{ type: "text" | "image_url" }`
        if (Array.isArray(content)) {
          const imgPart = content.find((c: { type?: string }) => c?.type === "image_url") as
            | { image_url?: { url?: string } }
            | undefined;
          const imgUrl = imgPart?.image_url?.url ?? "";
          // Distinguish ink-only Supernote PNG vs reMarkable PNG by image payload length
          if (imgUrl.length > 150) {
            return {
              choices: [
                {
                  message: {
                    content: "Romans 8:18\nPresent sufferings are not worth comparing with future glory.",
                  },
                },
              ],
            };
          }
          return {
            choices: [
              {
                message: {
                  content: "Romans 8:15\nAdoption as sons breaks the spirit of slavery.",
                },
              },
            ],
          };
        }
        // Zero-prose router returns compact tuple plan matching whichever span text arrived
        const prompt = typeof content === "string" ? content : "";
        if (prompt.includes("If God is for us")) {
          return { choices: [{ message: { content: JSON.stringify({ s: [[0, "n", "ROM.8.31"]] }) } }] };
        }
        if (prompt.includes("The Lord is my shepherd")) {
          return { choices: [{ message: { content: JSON.stringify({ s: [[0, "n", "PSA.23.1"]] }) } }] };
        }
        if (prompt.includes("Present sufferings")) {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    s: [
                      [0, "h", "ROM.8.18"],
                      [1, "n", "ROM.8.18"],
                    ],
                  }),
                },
              },
            ],
          };
        }
        if (prompt.includes("Adoption as sons")) {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    s: [
                      [0, "h", "ROM.8.15"],
                      [1, "n", "ROM.8.15"],
                    ],
                  }),
                },
              },
            ],
          };
        }
        if (prompt.includes("Supernote ink note")) {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    s: [
                      [0, "h", "JHN.1.14"],
                      [1, "n", "JHN.1.14"],
                    ],
                  }),
                },
              },
            ],
          };
        }
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  s: [
                    [0, "n", "ROM.8.1", "JHN.3.18", "parallel"],
                    [1, "f", "c"],
                  ],
                }),
              },
            },
          ],
        };
      },
    } as unknown as Ai;

    const env: CaptureEnv = {
      VAULT: vault.fetcher,
      AI: mockAi,
      EMAIL_INGEST_DOMAIN: "in.example.test",
    };

    // 1. Enable Email-to-.leaf via Capture management API
    const enableRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email", {
        method: "POST",
        headers: { authorization: `Bearer ${vault.ownerToken}` },
      }),
      env,
      engine,
    );
    expect(enableRes.status).toBe(201);
    const enabled = (await enableRes.json()) as {
      ok: boolean;
      enabled: boolean;
      token: string;
      address: string;
      emailRoutingConfigured: boolean;
    };
    expect(enabled.ok).toBe(true);
    expect(enabled.enabled).toBe(true);
    expect(enabled.emailRoutingConfigured).toBe(true);
    expect(enabled.address).toBe(`${enabled.token}@in.example.test`);

    // 2. Inbound reMarkable converted-text email with uppercase recipient + +subaddress + #subject tag
    const remarkableEml = [
      "From: reMarkable <my@remarkable.com>",
      `To: ${enabled.token.toUpperCase()}+morning@IN.EXAMPLE.TEST`,
      "Subject: Fwd: Romans 8 #sermon",
      "Date: Mon, 21 Dec 2026 08:15:00 +0000",
      "Message-ID: <rm-msg-001@remarkable.com>",
      'Content-Type: text/plain; charset="utf-8"',
      "",
      "Forensic acquittal in Christ means no condemnation (cf. John 3:18).",
      "Buy milk on the way home.",
      "",
      "Sent from my reMarkable",
    ].join("\r\n");

    const { message: msg1, getRejectedReason: rej1 } = makeInboundMessage(
      remarkableEml,
      `${enabled.token.toUpperCase()}+morning@IN.EXAMPLE.TEST`,
    );
    const res1 = await handleCaptureEmail(msg1, env, engine);
    expect(rej1()).toBeNull();
    expect(res1.ok).toBe(true);
    expect(res1.status).toBe("ingested");
    expect(res1.proofPassed).toBe(true);
    expect(res1.added).toBeGreaterThanOrEqual(2);
    expect(vault.broadcasts.length).toBeGreaterThanOrEqual(1);
    expect(vault.broadcasts[vault.broadcasts.length - 1]?.originClientId).toBe("email-ingest");

    const leafAfter1 = await vault.getLeaf();
    expect(leafAfter1).toContain("@ROM.8.1");
    expect(leafAfter1).toContain("Forensic acquittal in Christ means no condemnation (cf. John 3:18).");
    expect(leafAfter1).toContain("xref -> JHN.3.18");
    expect(leafAfter1).toContain("#morning #sermon");
    expect(leafAfter1).toContain("via ai:cf-gemma-4-26b");
    expect(leafAfter1).not.toContain("verified ");
    expect(leafAfter1).not.toContain("Buy milk");
    expect(leafAfter1).not.toContain("Sent from my reMarkable");

    // 3. Duplicate SMTP retry with identical Message-ID MUST NOT double-insert
    const { message: msg1Retry } = makeInboundMessage(remarkableEml, enabled.address);
    const res1Retry = await handleCaptureEmail(msg1Retry, env, engine);
    expect(res1Retry.ok).toBe(true);
    expect(res1Retry.status).toBe("duplicate");
    expect(res1Retry.duplicate).toBe(true);
    expect(await vault.getLeaf()).toBe(leafAfter1);

    // 4. Multipart PNG handwriting attachment (reMarkable "Send as PNG") -> Vision OCR -> proposed
    const samplePng = await encodeRgbaToGrayscalePng(new Uint8ClampedArray(16), 2, 2);
    const pngEml = [
      "From: my@remarkable.com",
      `To: ${enabled.address}`,
      "Subject: Romans 8",
      "Message-ID: <rm-png-002@remarkable.com>",
      'Content-Type: multipart/mixed; boundary="mix1"',
      "",
      "--mix1",
      'Content-Type: image/png; name="page1.png"',
      'Content-Disposition: attachment; filename="page1.png"',
      "Content-Transfer-Encoding: base64",
      "",
      toBase64(samplePng),
      "--mix1--",
    ].join("\r\n");

    const resPng = await ingestRawEmail(pngEml, enabled.address, env, engine);
    expect(resPng.ok).toBe(true);
    expect(resPng.status).toBe("ingested");
    expect(await vault.getLeaf()).toContain("@ROM.8.15");
    expect(await vault.getLeaf()).toContain("Adoption as sons breaks the spirit of slavery.");

    // 5. Supernote `.note` attachment with embedded RECOGNTEXT (no Vision OCR needed)
    const snRtrBytes = buildSyntheticSupernote({
      recognText: "John 1:14\nThe Word dwelt among us — Supernote ink note.",
    });
    const snEml = [
      "From: dylan@example.com",
      `To: ${enabled.address}`,
      "Subject: John 1",
      "Message-ID: <sn-rtr-003@example.com>",
      'Content-Type: multipart/mixed; boundary="sn1"',
      "",
      "--sn1",
      'Content-Type: application/octet-stream; name="john1.note"',
      'Content-Disposition: attachment; filename="john1.note"',
      "Content-Transfer-Encoding: base64",
      "",
      toBase64(snRtrBytes),
      "--sn1--",
    ].join("\r\n");

    const resSn = await ingestRawEmail(snEml, enabled.address, env, engine);
    expect(resSn.ok).toBe(true);
    expect(resSn.sourceKind).toBe("supernote_rtr");
    expect(await vault.getLeaf()).toContain("Supernote ink note");

    // 5b. Ink-only Supernote `.note` (NO RECOGNTEXT -> pure-TS PNG encoder -> Vision OCR -> proposed!)
    const snInkOnlyBytes = buildSyntheticSupernote({ recognText: null });
    const snInkEml = [
      "From: dylan@example.com",
      `To: ${enabled.address}`,
      "Subject: Romans 8",
      "Message-ID: <sn-ink-003b@example.com>",
      'Content-Type: multipart/mixed; boundary="sn2"',
      "",
      "--sn2",
      'Content-Type: application/octet-stream; name="rom8-ink.note"',
      'Content-Disposition: attachment; filename="rom8-ink.note"',
      "Content-Transfer-Encoding: base64",
      "",
      toBase64(snInkOnlyBytes),
      "--sn2--",
    ].join("\r\n");
    const resSnInk = await ingestRawEmail(snInkEml, enabled.address, env, engine);
    expect(resSnInk.ok).toBe(true);
    expect(resSnInk.sourceKind).toBe("supernote_ink");
    expect(await vault.getLeaf()).toContain("@ROM.8.18");
    expect(await vault.getLeaf()).toContain("Present sufferings are not worth comparing with future glory.");

    // 6. Voice memo audio attachment -> Whisper -> proposed
    const audioEml = [
      "From: dylan@example.com",
      `To: ${enabled.address}`,
      "Subject: Psalm 23",
      "Message-ID: <voice-004@example.com>",
      'Content-Type: multipart/mixed; boundary="aud1"',
      "",
      "--aud1",
      'Content-Type: audio/mp4; name="reflection.m4a"',
      'Content-Disposition: attachment; filename="reflection.m4a"',
      "Content-Transfer-Encoding: base64",
      "",
      toBase64(new Uint8Array([1, 2, 3, 4, 5, 6])),
      "--aud1--",
    ].join("\r\n");

    const resAudio = await ingestRawEmail(audioEml, enabled.address, env, engine);
    expect(resAudio.ok).toBe(true);
    expect(resAudio.sourceKind).toBe("voice");
    expect(await vault.getLeaf()).toContain("@PSA.23.1");

    // 7. Vector-only PDF attachment logs clear `unsupported` entry without crashing
    const pdfEml = [
      "From: my@remarkable.com",
      `To: ${enabled.address}`,
      "Subject: Genesis 1",
      "Message-ID: <pdf-005@remarkable.com>",
      'Content-Type: multipart/mixed; boundary="pdf1"',
      "",
      "--pdf1",
      'Content-Type: application/pdf; name="gen1.pdf"',
      'Content-Disposition: attachment; filename="gen1.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      toBase64(new TextEncoder().encode("%PDF-1.7\n<< /Type /Catalog >>\n%%EOF")),
      "--pdf1--",
    ].join("\r\n");

    const resPdf = await ingestRawEmail(pdfEml, enabled.address, env, engine);
    expect(resPdf.ok).toBe(false);
    expect(resPdf.status).toBe("unsupported");
    expect(resPdf.detail).toContain("PNG or Text");

    // 8. Live UI `/api/capture/email/simulate` endpoint ingests cleanly against caller's own vault
    // Also verify inline <4 KB email-signature PNG icons in HTML forwards do NOT trigger Vision OCR
    const inlineLogoEml = [
      "From: pastor@church.org",
      `To: ${enabled.address}`,
      "Subject: Romans 8",
      "Message-ID: <inline-logo-006@church.org>",
      'Content-Type: multipart/related; boundary="rel1"',
      "",
      "--rel1",
      'Content-Type: text/html; charset="utf-8"',
      "",
      "<p>Romans 8:31 — If God is for us, who can be against us?</p><img src=\"cid:logo\">",
      "--rel1",
      'Content-Type: image/png; name="logo.png"',
      "Content-ID: <logo>",
      "Content-Disposition: inline",
      "Content-Transfer-Encoding: base64",
      "",
      toBase64(samplePng),
      "--rel1--",
    ].join("\r\n");
    const aiCallsBeforeLogo = aiCalls;
    const resLogo = await ingestRawEmail(inlineLogoEml, enabled.address, env, engine);
    expect(resLogo.ok).toBe(true);
    // Only 1 AI call (zero-prose router), NOT 2 (Vision OCR was skipped for the tiny inline logo!)
    expect(aiCalls - aiCallsBeforeLogo).toBe(1);

    const simRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email/simulate", {
        method: "POST",
        headers: {
          authorization: `Bearer ${vault.ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          subject: "Romans 8 #sim",
          body: "Romans 8:28\nAll things work together for good.",
        }),
      }),
      { ...env, AI: undefined }, // verify deterministic `via tool:email` fallback too!
      engine,
    );
    expect(simRes.status).toBe(200);
    const simData = (await simRes.json()) as { ok: boolean; status: string; leafFragment: string };
    expect(simData.ok).toBe(true);
    expect(simData.status).toBe("ingested");
    expect(simData.leafFragment).toContain("via tool:email");
    expect(await vault.getLeaf()).toContain("All things work together for good.");

    // 9. Recent activity list reflects ingested + unsupported entries cleanly
    const statusRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email", {
        headers: { authorization: `Bearer ${vault.ownerToken}` },
      }),
      env,
      engine,
    );
    const statusJson = (await statusRes.json()) as {
      count: number;
      recent: Array<{ subject: string; status: string }>;
    };
    expect(statusJson.count).toBe(7);
    expect(statusJson.recent.some((r) => r.status === "unsupported" && r.subject === "Genesis 1")).toBe(true);
    expect(statusJson.recent.some((r) => r.status === "ingested" && r.subject === "Romans 8")).toBe(true);

    // 10. Rotate address immediately revokes old address at SMTP edge with ZERO AI compute
    const rotateRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email", {
        method: "POST",
        headers: { authorization: `Bearer ${vault.ownerToken}` },
      }),
      env,
      engine,
    );
    expect(rotateRes.status).toBe(200);
    const rotated = (await rotateRes.json()) as { address: string; rotated: boolean };
    expect(rotated.rotated).toBe(true);
    expect(rotated.address).not.toBe(enabled.address);

    const aiCallsBeforeRevoked = aiCalls;
    const { message: revokedMsg, getRejectedReason: revokedRej } = makeInboundMessage(
      remarkableEml,
      enabled.address,
    );
    const revokedRes = await handleCaptureEmail(revokedMsg, env, engine);
    expect(revokedRes.ok).toBe(false);
    expect(revokedRes.status).toBe("rejected");
    expect(revokedRej()).toBeTruthy();
    expect(aiCalls).toBe(aiCallsBeforeRevoked);

    // 11. Forged `verified` proposal directly to `/v1/ingest/email/push` is blocked by Rust WASM
    const rotatedToken = parseEmailIngestAddress(rotated.address)!.token.raw;
    const forgedRes = await vault.fetcher.fetch(
      new Request("https://account.route.bible/v1/ingest/email/push", {
        method: "POST",
        headers: {
          "x-interleaf-ingest-token": rotatedToken,
          "content-type": "text/plain",
        },
        body: "@ROM.8.1\n  note: [by human:dylan, verified human:dylan 2026-12-21]\n    Forged verified note.\n",
      }),
    );
    expect(forgedRes.status).toBe(403);
    expect(await vault.getLeaf()).not.toContain("Forged verified note");

    // 12. Disable email ingest revokes active address completely
    const disableRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email", {
        method: "DELETE",
        headers: { authorization: `Bearer ${vault.ownerToken}` },
      }),
      env,
      engine,
    );
    expect(disableRes.status).toBe(200);
    const { message: afterDisableMsg, getRejectedReason: disableRej } = makeInboundMessage(
      remarkableEml,
      rotated.address,
    );
    const afterDisableRes = await handleCaptureEmail(afterDisableMsg, env, engine);
    expect(afterDisableRes.status).toBe("rejected");
    expect(disableRej()).toBeTruthy();
  });
});
