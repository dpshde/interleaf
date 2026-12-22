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
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import type { CaptureEnv } from "../worker/auth.js";
import {
  cleanEmailBodyText,
  htmlToPlainText,
  parseEmailSubject,
  type InboundEmailMessageLike,
} from "../worker/email-ingest.js";
import { handleCaptureEmail, handleCaptureFetch, ingestRawEmail } from "../worker/index.js";

const wasmBytes = fs.readFileSync(
  path.resolve(import.meta.dir, "../../packages/interleaf/interleaf_wasm.wasm"),
);
const engine = getSyncInterleaf(wasmBytes);
setWorkerWasmInstanceForTest(new WebAssembly.Module(wasmBytes));

// Valid 1x1 PNG (68 bytes)
const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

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

/** Real in-memory Interleaf Vault Worker (`worker/index.ts` + `UserLeafEngine` SQLite + WASM). */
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
      return { fetch: (req) => eng!.fetch(req) };
    },
  };

  const stub = ns.get(ns.idFromName(userId));
  const tok = makeToken(userId);
  const initRes = await stub.fetch(
    new Request("https://account.route.bible/_internal/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId,
        secretHash: await sha256Hex(tok.secret),
        scopes: ["*"],
        clientId: "interleaf",
        ttlSec: 3600,
        name: displayName,
      }),
    }),
  );
  if (!initRes.ok) throw new Error(`Failed to seed owner token: ${initRes.status}`);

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
      return workerDefault.fetch(input instanceof Request ? input : new Request(input), vaultEnv as never);
    },
  } as unknown as Fetcher;

  const getLeaf = async (): Promise<string> => {
    const res = await fetcher.fetch(
      new Request("https://account.route.bible/v1/leaf", {
        headers: { authorization: `Bearer ${tok.raw}` },
      }),
    );
    return res.text();
  };

  return { userId, ownerToken: tok.raw, fetcher, broadcasts, getLeaf };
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
  test("round-trips 22-char userId losslessly, survives MTA uppercasing, and extracts +tag", () => {
    const uid = newUserId();
    const tok = makeEmailIngestToken(uid);
    expect(tok.raw.length).toBe(56);
    expect(tok.raw.length).toBeLessThanOrEqual(64);
    expect(tok.userId).toBe(uid);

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

describe("Email body normalization helpers", () => {
  test("strips signatures, reply tails, Outlook dividers, preserves Apple Mail forwards, and decodes HTML entities", () => {
    expect(
      cleanEmailBodyText("Romans 8:28 holds firm.\n\nOn Sun, Dec 20 at 9:00 AM Alice wrote:\n> old reply"),
    ).toBe("Romans 8:28 holds firm.");
    expect(cleanEmailBodyText("Sent from my reMarkable\n\n-- \nDylan")).toBe("");
    expect(
      cleanEmailBodyText("Romans 8:28 holds firm.\n\n________________________________\nFrom: Someone\nSent: Monday"),
    ).toBe("Romans 8:28 holds firm.");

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

    expect(htmlToPlainText("<p>Romans 8:1 &ldquo;no condemnation&rdquo; &mdash; grace&hellip;</p>")).toBe(
      "Romans 8:1 \u201cno condemnation\u201d \u2014 grace\u2026",
    );
    expect(parseEmailSubject("Re: Fwd: Psalm 23 #prayer #comfort")).toEqual({
      cleanedSubject: "Psalm 23",
      tags: ["#prayer", "#comfort"],
    });
  });
});

describe("End-to-end Email-to-.leaf (postal-mime + shared Capture pipeline <-> Real UserLeafDO + WASM)", () => {
  test("full lifecycle: enable, ingest text/HTML/PNG/audio, skip inline logos, dedup retry, PDF reject, rotate, disable, block forged verified", async () => {
    const vault = await createRealVaultHarness("Dylan");
    let aiCalls = 0;

    const mockAi = {
      async run(model: string, input: { messages?: Array<{ content: unknown }> }): Promise<unknown> {
        aiCalls++;
        if (model.includes("whisper")) {
          return { text: "Psalm 23:1 The Lord is my shepherd, I lack nothing." };
        }
        const content = input?.messages?.[0]?.content;
        if (Array.isArray(content)) {
          return {
            choices: [{ message: { content: "Romans 8:15\nAdoption as sons breaks the spirit of slavery." } }],
          };
        }
        const prompt = typeof content === "string" ? content : "";
        if (prompt.includes("The Lord is my shepherd")) {
          return { choices: [{ message: { content: JSON.stringify({ s: [[0, "n", "PSA.23.1"]] }) } }] };
        }
        if (prompt.includes("Adoption as sons")) {
          return {
            choices: [{ message: { content: JSON.stringify({ s: [[0, "h", "ROM.8.15"], [1, "n", "ROM.8.15"]] }) } }],
          };
        }
        if (prompt.includes("If God is for us")) {
          return { choices: [{ message: { content: JSON.stringify({ s: [[0, "n", "ROM.8.31"]] }) } }] };
        }
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({ s: [[0, "n", "ROM.8.1", "JHN.3.18", "parallel"], [1, "f", "c"]] }),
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
    expect(enabled.emailRoutingConfigured).toBe(true);
    expect(enabled.address).toBe(`${enabled.token}@in.example.test`);

    // 2. Inbound reMarkable UTF-8 text email with uppercase recipient + +subaddress + #subject tag
    const remarkableEml = [
      "From: reMarkable <my@remarkable.com>",
      `To: ${enabled.token.toUpperCase()}+morning@IN.EXAMPLE.TEST`,
      "Subject: Fwd: Romans 8 — πνεῦμα #sermon",
      "Date: Mon, 21 Dec 2026 08:15:00 +0000",
      "Message-ID: <rm-msg-001@remarkable.com>",
      'Content-Type: text/plain; charset="utf-8"',
      "",
      "Forensic acquittal in Christ — “no condemnation” (cf. John 3:18).",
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
    expect(vault.broadcasts.length).toBeGreaterThanOrEqual(1);
    expect(vault.broadcasts[vault.broadcasts.length - 1]?.originClientId).toBe("email-ingest");

    const leafAfter1 = await vault.getLeaf();
    expect(leafAfter1).toContain("@ROM.8.1");
    expect(leafAfter1).toContain("Forensic acquittal in Christ — “no condemnation” (cf. John 3:18).");
    expect(leafAfter1).toContain("xref -> JHN.3.18");
    expect(leafAfter1).toContain("#morning #sermon");
    expect(leafAfter1).toContain("via ai:cf-gemma-4-26b");
    expect(leafAfter1).not.toContain("verified ");
    expect(leafAfter1).not.toContain("Buy milk");
    expect(leafAfter1).not.toContain("Sent from my reMarkable");

    // 3. Duplicate SMTP retry with identical Message-ID is idempotent
    const { message: msg1Retry } = makeInboundMessage(remarkableEml, enabled.address);
    const res1Retry = await handleCaptureEmail(msg1Retry, env, engine);
    expect(res1Retry.ok).toBe(true);
    expect(res1Retry.status).toBe("duplicate");
    expect(await vault.getLeaf()).toBe(leafAfter1);

    // 4. reMarkable PNG attachment -> Vision OCR -> proposed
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
      TINY_PNG_B64,
      "--mix1--",
    ].join("\r\n");

    const resPng = await ingestRawEmail(pngEml, enabled.address, env, engine);
    expect(resPng.ok).toBe(true);
    expect(await vault.getLeaf()).toContain("@ROM.8.15");
    expect(await vault.getLeaf()).toContain("Adoption as sons breaks the spirit of slavery.");

    // 5. HTML forward with tiny inline signature logo skips Vision OCR cleanly
    const inlineLogoEml = [
      "From: pastor@church.org",
      `To: ${enabled.address}`,
      "Subject: Romans 8",
      "Message-ID: <inline-logo-003@church.org>",
      'Content-Type: multipart/related; boundary="rel1"',
      "",
      "--rel1",
      'Content-Type: text/html; charset="utf-8"',
      "",
      '<p>Romans 8:31 &mdash; If God is for us, who can be against us?</p><img src="cid:logo">',
      "--rel1",
      'Content-Type: image/png; name="logo.png"',
      "Content-ID: <logo>",
      "Content-Disposition: inline",
      "Content-Transfer-Encoding: base64",
      "",
      TINY_PNG_B64,
      "--rel1--",
    ].join("\r\n");
    const aiCallsBeforeLogo = aiCalls;
    const resLogo = await ingestRawEmail(inlineLogoEml, enabled.address, env, engine);
    expect(resLogo.ok).toBe(true);
    expect(aiCalls - aiCallsBeforeLogo).toBe(1); // zero-prose router only, NO Vision OCR!
    expect(await vault.getLeaf()).toContain("@ROM.8.31");

    // 6. Audio attachment -> Whisper STT -> proposed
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
      btoa("audio-bytes"),
      "--aud1--",
    ].join("\r\n");
    const resAudio = await ingestRawEmail(audioEml, enabled.address, env, engine);
    expect(resAudio.ok).toBe(true);
    expect(resAudio.sourceKind).toBe("voice");
    expect(await vault.getLeaf()).toContain("@PSA.23.1");

    // 7. PDF-only attachment returns honest `unsupported` status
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
      btoa("%PDF-1.7\n%%EOF"),
      "--pdf1--",
    ].join("\r\n");
    const resPdf = await ingestRawEmail(pdfEml, enabled.address, env, engine);
    expect(resPdf.ok).toBe(false);
    expect(resPdf.status).toBe("unsupported");

    // 8. Deterministic fallback (no AI bound) stamps honest `via tool:email`
    const detEml = [
      "From: dylan@example.com",
      `To: ${enabled.address}`,
      "Subject: Romans 8",
      "Message-ID: <det-006@example.com>",
      'Content-Type: text/plain; charset="utf-8"',
      "",
      "Romans 8:28\nAll things work together for good.",
    ].join("\r\n");
    const resDet = await ingestRawEmail(detEml, enabled.address, { ...env, AI: undefined }, engine);
    expect(resDet.ok).toBe(true);
    expect(resDet.leafFragment).toContain("via tool:email");
    expect(await vault.getLeaf()).toContain("All things work together for good.");

    // 9. Rotate immediately revokes old address at SMTP edge with zero AI compute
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
    const { message: revokedMsg, getRejectedReason: revokedRej } = makeInboundMessage(remarkableEml, enabled.address);
    const revokedRes = await handleCaptureEmail(revokedMsg, env, engine);
    expect(revokedRes.status).toBe("rejected");
    expect(revokedRej()).toBeTruthy();
    expect(aiCalls).toBe(aiCallsBeforeRevoked);

    // 10. Forged `verified` proposal directly to `/v1/ingest/email/push` is blocked (403) by Rust WASM
    const rotatedToken = parseEmailIngestAddress(rotated.address)!.token.raw;
    const forgedRes = await vault.fetcher.fetch(
      new Request("https://account.route.bible/v1/ingest/email/push", {
        method: "POST",
        headers: { "x-interleaf-ingest-token": rotatedToken, "content-type": "text/plain" },
        body: "@ROM.8.1\n  note: [by human:dylan, verified human:dylan 2026-12-21]\n    Forged verified note.\n",
      }),
    );
    expect(forgedRes.status).toBe(403);
    expect(await vault.getLeaf()).not.toContain("Forged verified note");

    // 11. Disable revokes active address completely
    const disableRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email", {
        method: "DELETE",
        headers: { authorization: `Bearer ${vault.ownerToken}` },
      }),
      env,
      engine,
    );
    expect(disableRes.status).toBe(200);
    const { message: afterDisableMsg, getRejectedReason: disableRej } = makeInboundMessage(remarkableEml, rotated.address);
    expect((await handleCaptureEmail(afterDisableMsg, env, engine)).status).toBe("rejected");
    expect(disableRej()).toBeTruthy();
  });

  test("ingests .leaf files, stamped PNG/PDF containers at 0 AI cost, text PDFs via toMarkdown, bounces scan-only PDFs, and records recent activity", async () => {
    const vault = await createRealVaultHarness("Dylan");
    let aiRunCalls = 0;
    let toMarkdownCalls = 0;

    const mockAi = {
      async run(_model: string, input: { messages?: Array<{ content: unknown }> }): Promise<unknown> {
        aiRunCalls++;
        const content = input?.messages?.[0]?.content;
        const prompt = typeof content === "string" ? content : "";
        if (prompt.includes("Faith comes from hearing")) {
          return {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    s: [
                      [0, "h", "ROM.10"],
                      [1, "h", "ROM.10.17"],
                      [2, "n", "ROM.10.17"],
                    ],
                  }),
                },
              },
            ],
          };
        }
        return { choices: [{ message: { content: JSON.stringify({ s: [[0, "n", "ROM.8.1"]] }) } }] };
      },
      async toMarkdown(file: { name: string; blob: Blob }): Promise<{ format: string; data: string }> {
        toMarkdownCalls++;
        const raw = await file.blob.text();
        if (raw.includes("TEXT_LAYER_OK")) {
          return { format: "markdown", data: "# Romans 10\n\nRomans 10:17\nFaith comes from hearing the message." };
        }
        return { format: "markdown", data: "" };
      },
    } as unknown as Ai;

    const env: CaptureEnv = {
      VAULT: vault.fetcher,
      AI: mockAi,
      EMAIL_INGEST_DOMAIN: "example.test",
    };

    // Enable address
    const enableRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email", {
        method: "POST",
        headers: { authorization: `Bearer ${vault.ownerToken}` },
      }),
      env,
      engine,
    );
    const enabled = (await enableRes.json()) as { address: string; recent?: unknown[] };
    expect(enabled.address).toMatch(/^in1\.[a-z2-7]{27}\.[a-z2-7]{24}@example\.test$/);
    expect(Array.isArray(enabled.recent)).toBe(true);

    // 1. Direct `.leaf` attachment carrying human verified stamp -> demoted to proposed via tool:email (0 AI calls)
    const verifiedLeaf = [
      'title "Sunday Notes"',
      "v11n eng",
      "by human:dylan",
      "",
      "@JHN.1.1",
      '  mark gold "In the beginning" [verified human:dylan 2026-12-20]',
      "  note: [verified human:dylan 2026-12-20]",
      "    The eternal Word was with God.",
      "",
    ].join("\n");
    const leafEml = [
      "From: dylan@example.com",
      `To: ${enabled.address.replace("@", "+gospel@")}`,
      "Subject: John 1 #prologue",
      "Message-ID: <leaf-att-001@example.com>",
      'Content-Type: multipart/mixed; boundary="lf1"',
      "",
      "--lf1",
      'Content-Type: text/plain; name="john1.leaf"',
      'Content-Disposition: attachment; filename="john1.leaf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(verifiedLeaf, "utf8").toString("base64"),
      "--lf1--",
    ].join("\r\n");

    const resLeaf = await ingestRawEmail(leafEml, enabled.address.replace("@", "+gospel@"), env, engine);
    expect(resLeaf.ok).toBe(true);
    expect(aiRunCalls).toBe(0);
    const afterLeaf = await vault.getLeaf();
    expect(afterLeaf).toContain("@JHN.1.1");
    expect(afterLeaf).toContain("The eternal Word was with God.");
    expect(afterLeaf).toContain("via tool:email");
    expect(afterLeaf).toContain("#gospel");
    expect(afterLeaf).toContain("#prologue");
    expect(afterLeaf).not.toContain("verified ");

    // 2. Stamped PNG container -> extracts embedded .leaf at 0 AI calls (no Vision OCR!)
    const rawPng = Uint8Array.from(Buffer.from(TINY_PNG_B64, "base64"));
    const stampedPng = engine.embedLeafContainer(
      rawPng,
      'v11n eng\nby human:dylan\n\n@EPH.2.8\n  note: [verified human:dylan 2026-12-20]\n    Saved by grace through faith.\n',
    );
    expect(stampedPng.ok).toBe(true);
    expect(stampedPng.bytes).toBeTruthy();

    const stampedPngEml = [
      "From: dylan@example.com",
      `To: ${enabled.address}`,
      "Subject: Ephesians 2",
      "Message-ID: <stamped-png-002@example.com>",
      'Content-Type: multipart/mixed; boundary="sp1"',
      "",
      "--sp1",
      'Content-Type: image/png; name="eph2-interleaf.png"',
      'Content-Disposition: attachment; filename="eph2-interleaf.png"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(stampedPng.bytes!).toString("base64"),
      "--sp1--",
    ].join("\r\n");

    const resStampedPng = await ingestRawEmail(stampedPngEml, enabled.address, env, engine);
    expect(resStampedPng.ok).toBe(true);
    expect(aiRunCalls).toBe(0);
    expect(await vault.getLeaf()).toContain("Saved by grace through faith.");

    // 3. Text PDF -> Workers AI `toMarkdown` extracts text -> routed & saved
    const textPdfEml = [
      "From: dylan@example.com",
      `To: ${enabled.address}`,
      "Subject: Romans 10",
      "Message-ID: <text-pdf-003@example.com>",
      'Content-Type: multipart/mixed; boundary="tp1"',
      "",
      "--tp1",
      'Content-Type: application/pdf; name="romans10.pdf"',
      'Content-Disposition: attachment; filename="romans10.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("%PDF-1.7\nTEXT_LAYER_OK\n%%EOF", "utf8").toString("base64"),
      "--tp1--",
    ].join("\r\n");

    const resTextPdf = await ingestRawEmail(textPdfEml, enabled.address, env, engine);
    expect(resTextPdf.ok).toBe(true);
    expect(toMarkdownCalls).toBe(1);
    expect(await vault.getLeaf()).toContain("Faith comes from hearing the message.");

    // 4. Scan-only PDF (empty `toMarkdown`) -> unsupported + SMTP bounce + recorded in `recent`
    const scanPdfEml = [
      "From: dylan@example.com",
      `To: ${enabled.address}`,
      "Subject: Handwritten Scan",
      "Message-ID: <scan-pdf-004@example.com>",
      'Content-Type: multipart/mixed; boundary="sc1"',
      "",
      "--sc1",
      'Content-Type: application/pdf; name="scan.pdf"',
      'Content-Disposition: attachment; filename="scan.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("%PDF-1.7\n%%EOF", "utf8").toString("base64"),
      "--sc1--",
    ].join("\r\n");

    const { message: scanMsg, getRejectedReason: scanRej } = makeInboundMessage(scanPdfEml, enabled.address);
    const resScan = await handleCaptureEmail(scanMsg, env, engine);
    expect(resScan.ok).toBe(false);
    expect(resScan.status).toBe("unsupported");
    expect(scanRej()).toContain("Scanned PDF has no text layer");

    // 5. GET /api/capture/email reports recent activity ring buffer (newest first, <= 5 entries)
    const statusRes = await handleCaptureFetch(
      new Request("https://capture.example.test/api/capture/email", {
        method: "GET",
        headers: { authorization: `Bearer ${vault.ownerToken}` },
      }),
      env,
      engine,
    );
    const status = (await statusRes.json()) as {
      ok: boolean;
      recent: Array<{ status: string; subject: string; added: number; detail: string | null }>;
    };
    expect(status.ok).toBe(true);
    expect(status.recent.length).toBe(4);
    expect(status.recent[0]?.status).toBe("unsupported");
    expect(status.recent[0]?.subject).toBe("Handwritten Scan");
    expect(status.recent[0]?.detail).toContain("Scanned PDF has no text layer");
    expect(status.recent[1]?.status).toBe("ingested");
    expect(status.recent[1]?.subject).toBe("Romans 10");
  });
});
