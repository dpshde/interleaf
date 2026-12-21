import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import type { CaptureEnv } from "../worker/auth.js";
import { handleCaptureFetch } from "../worker/index.js";

const wasmBytes = fs.readFileSync(
  path.resolve(import.meta.dir, "../../packages/interleaf/interleaf_wasm.wasm"),
);
const engine = getSyncInterleaf(wasmBytes);

function mockVault(actor = "human:dylan") {
  let lastPatchedLeaf: string | null = null;
  const fetcher = {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const req = input instanceof Request ? input : new Request(input);
      const hasAuth = Boolean(req.headers.get("cookie") || req.headers.get("authorization"));
      if (!hasAuth) {
        return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
      }
      if (req.method === "GET") {
        return new Response(JSON.stringify({ header: { by: actor } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (req.method === "PATCH") {
        lastPatchedLeaf = await req.text();
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  } as unknown as Fetcher;
  return { fetcher, getLastPatched: () => lastPatchedLeaf };
}

function mockAi(planPayload: Record<string, unknown>, whisperText = "No condemnation in Christ Jesus.") {
  return {
    async run(model: string): Promise<unknown> {
      if (model.includes("whisper")) {
        return { text: whisperText };
      }
      return {
        choices: [{ message: { content: JSON.stringify(planPayload) } }],
      };
    },
  } as unknown as Ai;
}

describe("Cloudflare Worker API (/api/capture/*)", () => {
  test("GET /health reports WASM book catalog and bindings", async () => {
    const res = await handleCaptureFetch(new Request("https://capture.interleaf.bible/health"), {}, engine);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; books: number };
    expect(data.ok).toBe(true);
    expect(data.books).toBe(85);
  });

  test("rejects unauthenticated AI route calls when VAULT is bound", async () => {
    const vault = mockVault();
    const env: CaptureEnv = { VAULT: vault.fetcher, AI: mockAi({}) };
    const req = new Request("https://capture.interleaf.bible/api/capture/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lines: ["Romans 8:1", "No condemnation"] }),
    });
    const res = await handleCaptureFetch(req, env, engine);
    expect(res.status).toBe(401);
  });

  test("POST /api/capture/route filters clutter and proves 0-byte SHA-256 identity", async () => {
    const vault = mockVault("human:dylan");
    const env: CaptureEnv = {
      VAULT: vault.fetcher,
      AI: mockAi({
        s0: { kind: "note", ref: "LUK.15.25-32", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
        s1: { kind: "filter", ref: "", to_ref: "", rel: "see", confidence: "high", filter_reason: "non_scripture_clutter" },
      }),
    };

    const req = new Request("https://capture.interleaf.bible/api/capture/route", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer sv2.dylan.secret",
      },
      body: JSON.stringify({
        lines: [
          "The older brother's resentment shows you can be lost inside the Father's house too.",
          "Buy coffee filters after church",
        ],
        sourceKind: "supernote_rtr",
      }),
    });
    const res = await handleCaptureFetch(req, env, engine);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      actor: string;
      proof: { passed: boolean; byteIdentityVerified: boolean; filteredSpans: number };
      leafHuman: string;
    };
    expect(data.ok).toBe(true);
    expect(data.actor).toBe("human:dylan");
    expect(data.proof.passed).toBe(true);
    expect(data.proof.byteIdentityVerified).toBe(true);
    expect(data.proof.filteredSpans).toBe(1);
    expect(data.leafHuman).toContain("@LUK.15.25-32");
    expect(data.leafHuman).not.toContain("coffee filters");
  });

  test("POST /api/capture/transcribe handles audio upload + Whisper + zero-prose router", async () => {
    const vault = mockVault("human:dylan");
    const env: CaptureEnv = {
      VAULT: vault.fetcher,
      AI: mockAi(
        {
          s0: { kind: "note", ref: "ROM.8.1", to_ref: "JHN.3.18", rel: "parallel", confidence: "high", filter_reason: "none" },
        },
        "There is no condemnation in Christ, which echoes John 3:18.",
      ),
    };

    const form = new FormData();
    form.append("audio", new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }), "note.webm");
    form.append("chapterHint", "ROM.8");
    const req = new Request("https://capture.interleaf.bible/api/capture/transcribe", {
      method: "POST",
      headers: { cookie: "sv_session=ok" },
      body: form,
    });

    const res = await handleCaptureFetch(req, env, engine);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; transcript: string; leafVerified: string; proof: { passed: boolean } };
    expect(data.ok).toBe(true);
    expect(data.transcript).toContain("no condemnation");
    expect(data.leafVerified).toContain("@ROM.8.1");
    expect(data.leafVerified).toContain("xref -> JHN.3.18");
    expect(data.proof.passed).toBe(true);
  });

  test("POST /api/capture/push validates .leaf before PATCH /v1/leaf", async () => {
    const vault = mockVault("human:dylan");
    const env: CaptureEnv = { VAULT: vault.fetcher };

    // Invalid ref (ROM.8.99 -> E004) must be blocked with 422 before hitting VAULT
    const badReq = new Request("https://capture.interleaf.bible/api/capture/push", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "sv_session=ok" },
      body: JSON.stringify({ leafFragment: "@ROM.8.99\n  note:\n    Bad verse\n" }),
    });
    const badRes = await handleCaptureFetch(badReq, env, engine);
    expect(badRes.status).toBe(422);
    expect(vault.getLastPatched()).toBeNull();

    // Valid fragment forwards cleanly via PATCH /v1/leaf
    const goodReq = new Request("https://capture.interleaf.bible/api/capture/push", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: "sv_session=ok" },
      body: JSON.stringify({
        leafFragment: "@ROM.8.1\n  note: #voice [by human:dylan, date 2026-12-19]\n    No condemnation in Christ.\n",
      }),
    });
    const goodRes = await handleCaptureFetch(goodReq, env, engine);
    expect(goodRes.status).toBe(200);
    expect(vault.getLastPatched()).toContain("@ROM.8.1");
  });

  test("OAuth 2.1 PKCE /auth/login redirects to account.route.bible and /auth/callback sets HttpOnly ic_token", async () => {
    const loginRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/auth/login"),
      {},
      engine,
    );
    expect(loginRes.status).toBe(302);
    const loc = new URL(loginRes.headers.get("location")!);
    expect(loc.origin).toBe("https://account.route.bible");
    expect(loc.pathname).toBe("/oauth/authorize");
    expect(loc.searchParams.get("client_id")).toBe("https://capture.interleaf.bible");
    expect(loc.searchParams.get("redirect_uri")).toBe("https://capture.interleaf.bible/auth/callback");
    expect(loc.searchParams.get("code_challenge_method")).toBe("S256");

    const pkceCookie = loginRes.headers.get("set-cookie")!.split(";")[0];
    const state = loc.searchParams.get("state")!;

    const oauthVault = {
      async fetch(): Promise<Response> {
        return new Response(JSON.stringify({ access_token: "sv2.dylan.tok123", expires_in: 3600 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    } as unknown as Fetcher;

    const cbRes = await handleCaptureFetch(
      new Request(`https://capture.interleaf.bible/auth/callback?code=abc&state=${state}`, {
        headers: { cookie: pkceCookie },
      }),
      { VAULT: oauthVault },
      engine,
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/");
    expect(cbRes.headers.get("set-cookie")).toContain("ic_token=sv2.dylan.tok123");
    expect(cbRes.headers.get("set-cookie")).toContain("HttpOnly");
  });

  test("POST /api/capture/route surfaces aiError and falls back deterministically when Workers AI fails", async () => {
    const vault = mockVault("human:dylan");
    const brokenAi = {
      async run(): Promise<unknown> {
        throw new Error("Simulated Workers AI 500");
      },
    } as unknown as Ai;
    const req = new Request("https://capture.interleaf.bible/api/capture/route", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer sv2.dylan.secret",
      },
      body: JSON.stringify({
        lines: ["I just finished 1 Samuel 13 and 14.", "Saul's rash vow stands in stark contrast to Jonathan."],
      }),
    });
    const res = await handleCaptureFetch(req, { VAULT: vault.fetcher, AI: brokenAi }, engine);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      fallbackUsed: boolean;
      aiError?: string;
      leafHuman: string;
      proof: { passed: boolean };
    };
    expect(data.ok).toBe(true);
    expect(data.fallbackUsed).toBe(true);
    expect(data.aiError).toContain("Simulated Workers AI 500");
    expect(data.leafHuman).toContain("@1SA.13-14");
    expect(data.proof.passed).toBe(true);
  });

  test("POST /api/capture/route loads BSB passage context from env.VAULT and injects it into AI prompt", async () => {
    let seenPrompt = "";
    const vaultWithBsb = {
      async fetch(input: RequestInfo | URL): Promise<Response> {
        const req = input instanceof Request ? input : new Request(input);
        const url = new URL(req.url);
        if (url.pathname === "/data/bsb/1SA.json") {
          return new Response(
            JSON.stringify({
              verses: [
                ["1SA.14.6", "Nothing can hinder the LORD from saving, whether by many or by few.", ["Jonathan"]],
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ header: { by: "human:dylan" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    } as unknown as Fetcher;

    const inspectingAi = {
      async run(_model: string, input: { messages?: Array<{ content?: string }> }): Promise<unknown> {
        seenPrompt = input.messages?.[0]?.content ?? "";
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  s0: { kind: "header", ref: "1SA.14", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
                  s1: { kind: "note", ref: "1SA.14.6", to_ref: "", rel: "see", confidence: "high", filter_reason: "none" },
                }),
              },
            },
          ],
        };
      },
    } as unknown as Ai;

    const req = new Request("https://capture.interleaf.bible/api/capture/route", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sv2.dylan.secret" },
      body: JSON.stringify({
        lines: ["I just finished 1 Samuel 14.", "Nothing can hinder the Lord from saving by many or by few."],
        paragraphs: [0, 1],
      }),
    });
    const res = await handleCaptureFetch(req, { VAULT: vaultWithBsb, AI: inspectingAi }, engine);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; bsbGrounded: boolean; leafHuman: string };
    expect(data.ok).toBe(true);
    expect(data.bsbGrounded).toBe(true);
    expect(seenPrompt).toContain("Passage Text (BSB) for exact verse grounding:");
    expect(seenPrompt).toContain("1SA.14.6: Nothing can hinder the LORD");
    expect(data.leafHuman).toContain("@1SA.14.6");
  });

  test("POST /api/capture/ocr transcribes multi-page ink images in parallel and enforces auth & payload validation", async () => {
    const vault = mockVault("human:dylan");
    let callIdx = 0;
    const visionAi = {
      async run(): Promise<unknown> {
        const idx = ++callIdx;
        return {
          choices: [
            {
              message: {
                content:
                  idx === 1
                    ? "1 Corinthians 10\nCan ≠ Should"
                    : "Conscience matters but is not master",
              },
            },
          ],
        };
      },
    } as unknown as Ai;

    // Reject unauthenticated OCR calls
    const unauthRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/api/capture/ocr", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pages: [{ page: 1, dataUrl: "data:image/png;base64,iVBORw0KGgo=" }] }),
      }),
      { VAULT: vault.fetcher, AI: visionAi },
      engine,
    );
    expect(unauthRes.status).toBe(401);

    // Reject non-image data URL
    const badRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/api/capture/ocr", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer sv2.dylan.secret" },
        body: JSON.stringify({ pages: [{ page: 1, dataUrl: "https://evil.example/a.png" }] }),
      }),
      { VAULT: vault.fetcher, AI: visionAi },
      engine,
    );
    expect(badRes.status).toBe(400);

    // Valid multi-page Supernote ink transcription
    const okRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/api/capture/ocr", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer sv2.dylan.secret" },
        body: JSON.stringify({
          pages: [
            { page: 1, dataUrl: "data:image/png;base64,iVBORw0KGgo=" },
            { page: 2, dataUrl: "data:image/png;base64,iVBORw0KGgo=" },
          ],
        }),
      }),
      { VAULT: vault.fetcher, AI: visionAi },
      engine,
    );
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as {
      ok: boolean;
      text: string;
      lines: string[];
      linePages: number[];
    };
    expect(data.ok).toBe(true);
    expect(data.lines).toEqual([
      "1 Corinthians 10",
      "Can ≠ Should",
      "Conscience matters but is not master",
    ]);
    expect(data.linePages).toEqual([1, 1, 2]);
    expect(data.text).not.toContain("--- PAGE");
  });

  test("POST /api/capture/route parses compact zero-prose tuple responses cleanly", async () => {
    const vault = mockVault("human:dylan");
    const tupleAi = {
      async run(): Promise<unknown> {
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  s: [
                    [0, "f", "m"],
                    [1, "h", "1CO.10"],
                    [2, "n", "1CO.10.23"],
                    [3, "x", "1CO.10.23", "ROM.14.13", "parallel"],
                  ],
                }),
              },
            },
          ],
        };
      },
    } as unknown as Ai;

    const req = new Request("https://capture.interleaf.bible/api/capture/route", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sv2.dylan.secret" },
      body: JSON.stringify({
        lines: ["HV Sermon Notes", "1 Corinthians 10", "Can ≠ Should", "cf. Romans 14:13"],
      }),
    });
    const res = await handleCaptureFetch(req, { VAULT: vault.fetcher, AI: tupleAi }, engine);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      fallbackUsed: boolean;
      leafPending: string;
      proof: { passed: boolean; filteredSpans: number };
    };
    expect(data.ok).toBe(true);
    expect(data.fallbackUsed).toBe(false);
    expect(data.proof.passed).toBe(true);
    expect(data.proof.filteredSpans).toBe(1);
    expect(data.leafPending).toContain("@1CO.10.23");
    expect(data.leafPending).toContain("xref -> ROM.14.13 [rel parallel");
    expect(data.leafPending).not.toContain("HV Sermon Notes");
  });

  test("abuse protection: enforces rate limits (429), CSRF Origin checks (403), Content-Length caps (413), and 429 model failover", async () => {
    const vault = mockVault("human:dylan");
    const denyLimiter = { async limit() { return { success: false }; } };
    const allowLimiter = { async limit() { return { success: true }; } };

    // 1. CSRF cross-origin cookie POST blocked with 403
    const csrfRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/api/capture/route", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: "ic_token=sv2.dylan.tok",
          origin: "https://evil.example",
        },
        body: JSON.stringify({ lines: ["Romans 8:1", "No condemnation"] }),
      }),
      { VAULT: vault.fetcher, AI: mockAi({}), AI_LIMITER: allowLimiter },
      engine,
    );
    expect(csrfRes.status).toBe(403);

    // 2. Oversized Content-Length rejected with 413 before body parsing
    const bigRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/api/capture/route", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer sv2.dylan.secret",
          "content-length": String(1024 * 1024),
        },
        body: JSON.stringify({ lines: ["Romans 8:1"] }),
      }),
      { VAULT: vault.fetcher, AI: mockAi({}) },
      engine,
    );
    expect(bigRes.status).toBe(413);

    // 3. Per-user AI rate limit returns 429 + Retry-After: 60
    const rlRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/api/capture/route", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer sv2.dylan.secret" },
        body: JSON.stringify({ lines: ["Romans 8:1", "No condemnation"] }),
      }),
      { VAULT: vault.fetcher, AI: mockAi({}), AI_LIMITER: denyLimiter },
      engine,
    );
    expect(rlRes.status).toBe(429);
    expect(rlRes.headers.get("retry-after")).toBe("60");

    // 4. Auth endpoint IP rate limit returns 429
    const authRlRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/auth/login", {
        headers: { "cf-connecting-ip": "203.0.113.10" },
      }),
      { AUTH_LIMITER: denyLimiter },
      engine,
    );
    expect(authRlRes.status).toBe(429);

    // 5. Gemma 429 automatically fails over to native 300 RPM Mistral Small 3.1
    const failoverAi = {
      async run(model: string): Promise<unknown> {
        if (model.includes("gemma")) {
          throw new Error("429 Too Many Requests: rate limit exceeded");
        }
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({ s: [[0, "h", "ROM.8.1"], [1, "n", "ROM.8.1"]] }),
              },
            },
          ],
        };
      },
    } as unknown as Ai;
    const foRes = await handleCaptureFetch(
      new Request("https://capture.interleaf.bible/api/capture/route", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer sv2.dylan.secret" },
        body: JSON.stringify({ lines: ["Romans 8:1", "No condemnation"] }),
      }),
      { VAULT: vault.fetcher, AI: failoverAi, AI_LIMITER: allowLimiter },
      engine,
    );
    expect(foRes.status).toBe(200);
    const foData = (await foRes.json()) as { routerModel: string; fallbackUsed: boolean; leafPending: string };
    expect(foData.fallbackUsed).toBe(false);
    expect(foData.routerModel).toContain("mistral-small-3.1");
    expect(foData.leafPending).toContain("@ROM.8.1");
    expect(foRes.headers.get("x-frame-options")).toBe("DENY");
    expect(foRes.headers.get("x-content-type-options")).toBe("nosniff");
  });

  test("POST /api/capture/route stamps the note's written date into header, brackets, and API response", async () => {
    const vault = mockVault("human:dylan");
    const env: CaptureEnv = {
      VAULT: vault.fetcher,
      AI: mockAi({
        s: [
          [0, "h", "LUK.24"],
          [1, "f", "m"],
          [2, "n", "LUK.24.12"],
          [3, "n", "LUK.24.16"],
        ],
      }),
    };

    const req = new Request("https://capture.interleaf.bible/api/capture/route", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer sv2.dylan.secret",
      },
      body: JSON.stringify({
        title: "HV 12-20",
        lines: [
          "Highview - Luke 24",
          "12/20/2026",
          "- Peter's shame -> Faith at the tomb",
          "He shut their eyes to get to their hearts",
        ],
      }),
    });
    const res = await handleCaptureFetch(req, env, engine);
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      dateIso: string;
      detectedNoteDate: string | null;
      leafPending: string;
      leafDocumentPending: string;
      proof: { passed: boolean; byteIdentityVerified: boolean };
    };
    expect(data.ok).toBe(true);
    expect(data.proof.passed).toBe(true);
    expect(data.proof.byteIdentityVerified).toBe(true);
    expect(data.dateIso).toBe("2026-12-20");
    expect(data.detectedNoteDate).toBe("2026-12-20");
    expect(data.leafDocumentPending).toContain("\ndate 2026-12-20\n");
    expect(data.leafPending).toContain("[by human:dylan, via ai:cf-gemma-4-26b, date 2026-12-20]");
    expect(data.leafDocumentPending).not.toContain("12/20/2026");
  });
});
