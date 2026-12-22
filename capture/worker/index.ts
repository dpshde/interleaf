// @ts-expect-error — Cloudflare Workers bundles `.wasm` as WebAssembly.Module
import rawInterleafWasm from "../../packages/interleaf/interleaf_wasm.wasm";
import type { InterleafEngine } from "../../packages/interleaf/index.js";
import {
  extractBsbChapterTargets,
  formatBsbPassageContext,
  loadBsbVersesForTargets,
} from "../src/core/bsb-grounding.js";
import { compileAndVerifyCapture } from "../src/core/compiler.js";
import { getSyncInterleaf } from "../src/core/interleaf-bridge.js";
import type { BsbVerse, CapturePrecision, SourceModality, VerbatimSpan } from "../src/core/types.js";
import { createVerbatimSpans, splitRawSegmentsWithParagraphs } from "../src/core/verbatim.js";
import {
  runVisionHandwritingOcr,
  runWhisperTranscribe,
  runZeroProseRouter,
  ZERO_PROSE_ROUTER_MODEL,
} from "./ai-router.js";
import {
  checkSameOriginPost,
  clientIpKey,
  enforceRateLimit,
  handleOAuthCallback,
  handleOAuthLogin,
  handleOAuthLogout,
  proxyEmailIngestManagement,
  pushFragmentToVault,
  resolveVaultAuth,
  type CaptureEnv,
} from "./auth.js";
import {
  handleCaptureEmail,
  ingestRawEmail,
  MAX_INBOUND_EMAIL_BYTES,
  type InboundEmailMessageLike,
} from "./email-ingest.js";

export { handleCaptureEmail, ingestRawEmail };

const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_TRANSCRIBE_REQUEST_BYTES = 14 * 1024 * 1024;
const MAX_OCR_PAGES = 8;
const MAX_OCR_PAGE_CHARS = 3 * 1024 * 1024;
const MAX_OCR_TOTAL_CHARS = 10 * 1024 * 1024;
const MAX_OCR_REQUEST_BYTES = 11 * 1024 * 1024;
const MAX_ROUTE_REQUEST_BYTES = 256 * 1024;
const MAX_PUSH_REQUEST_BYTES = 512 * 1024;
const MAX_SPANS_PER_REQUEST = 80;
const MAX_TOTAL_CHARS = 36_000;
const VALID_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i;

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://interleaf.bible https://huggingface.co https://*.hf.co https://cdn-lfs.huggingface.co https://cdn-lfs-us-1.huggingface.co",
  "media-src 'self' blob:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

function noStoreJson(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      ...extraHeaders,
    },
  });
}

function rateLimitedJson(message = "Too many requests — wait a minute and try again."): Response {
  return noStoreJson({ ok: false, error: message }, 429, { "retry-after": "60" });
}

function checkContentLength(request: Request, maxBytes: number): Response | null {
  const raw = request.headers.get("content-length");
  if (!raw) return null;
  const n = Number.parseInt(raw, 10);
  if (Number.isFinite(n) && n > maxBytes) {
    return noStoreJson({ ok: false, error: "Request payload exceeds the size limit." }, 413);
  }
  return null;
}

function withSecurityHeaders(res: Response, isHtml: boolean): Response {
  const headers = new Headers(res.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("x-frame-options", "DENY");
  headers.set("referrer-policy", "no-referrer");
  headers.set("strict-transport-security", "max-age=31536000; includeSubDomains");
  if (isHtml) {
    headers.set("content-security-policy", PAGE_CSP);
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function normalizePrecision(raw: unknown): CapturePrecision {
  return raw === "chapter" ? "chapter" : "verse";
}

function getWorkerEngine(override?: InterleafEngine): InterleafEngine {
  if (override) return override;
  return getSyncInterleaf(rawInterleafWasm as WebAssembly.Module);
}

/**
 * Load CC0 BSB verses for the chapter(s) referenced in `spans` / `chapterHint`
 * directly via the zero-hop `env.VAULT` Service Binding to `interleaf`.
 */
async function loadWorkerBsbVerses(
  spans: readonly VerbatimSpan[],
  engine: InterleafEngine,
  chapterHint: string | null,
  env: CaptureEnv,
): Promise<BsbVerse[]> {
  if (!env.VAULT) return [];
  const targets = extractBsbChapterTargets(spans, engine, chapterHint);
  if (targets.length === 0) return [];
  return loadBsbVersesForTargets(targets, (url) => env.VAULT!.fetch(new Request(url)));
}

async function handleTranscribe(
  request: Request,
  env: CaptureEnv,
  engine: InterleafEngine,
): Promise<Response> {
  const csrfErr = checkSameOriginPost(request);
  if (csrfErr) return noStoreJson({ ok: false, error: csrfErr }, 403);
  const sizeErr = checkContentLength(request, MAX_TRANSCRIBE_REQUEST_BYTES);
  if (sizeErr) return sizeErr;

  const auth = await resolveVaultAuth(request, env, { requireAuth: true });
  if (!auth.ok) return noStoreJson({ ok: false, error: auth.error }, auth.status);
  if (!(await enforceRateLimit(env.AI_LIMITER, `ai:${auth.rateKey}`))) {
    return rateLimitedJson();
  }

  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  let transcript = "";
  let chapterHint: string | null = null;
  let precision: CapturePrecision = "verse";
  let audioBytes: Uint8Array | null = null;

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const hintField = form.get("chapterHint");
      if (typeof hintField === "string" && hintField.trim()) {
        chapterHint = hintField.trim().slice(0, 120);
      }
      const precField = form.get("precision");
      if (typeof precField === "string") precision = normalizePrecision(precField);
      const txField = form.get("transcript");
      if (typeof txField === "string" && txField.trim()) transcript = txField.trim();
      const audioField = form.get("audio");
      if (audioField && typeof audioField !== "string") {
        if (audioField.size > MAX_AUDIO_BYTES) {
          return noStoreJson({ ok: false, error: "Recording exceeds the 12 MB limit." }, 413);
        }
        if (audioField.size > 0) {
          audioBytes = new Uint8Array(await audioField.arrayBuffer());
        }
      }
    } else if (contentType.includes("application/json")) {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body !== "object") {
        return noStoreJson({ ok: false, error: "Invalid JSON body." }, 400);
      }
      if (typeof body.transcript === "string") transcript = body.transcript.trim();
      if (typeof body.chapterHint === "string" && body.chapterHint.trim()) {
        chapterHint = body.chapterHint.trim().slice(0, 120);
      }
      if (body.precision !== undefined) precision = normalizePrecision(body.precision);
    } else {
      return noStoreJson(
        { ok: false, error: "Expected multipart/form-data or application/json." },
        415,
      );
    }
  } catch {
    return noStoreJson({ ok: false, error: "Could not read request payload." }, 400);
  }

  if (audioBytes) {
    if (!env.AI) {
      return noStoreJson({ ok: false, error: "Cloudflare Workers AI binding is not configured." }, 503);
    }
    try {
      transcript = await runWhisperTranscribe(env.AI, audioBytes, chapterHint);
    } catch {
      return noStoreJson({ ok: false, error: "Speech transcription failed. Please try again." }, 502);
    }
  }

  if (!transcript) {
    return noStoreJson({ ok: false, error: "No speech or text detected." }, 422);
  }
  if (transcript.length > MAX_TOTAL_CHARS) {
    return noStoreJson({ ok: false, error: "Transcript exceeds the single-capture limit." }, 413);
  }

  const rawSegments = splitRawSegmentsWithParagraphs(transcript, "voice").slice(0, MAX_SPANS_PER_REQUEST);
  const spans = await createVerbatimSpans(
    rawSegments.map((s) => s.text),
    "voice",
    engine,
    rawSegments.map((s) => ({ paragraph: s.paragraph })),
  );
  const bsbVerses = await loadWorkerBsbVerses(spans, engine, chapterHint, env);
  const passageContext = formatBsbPassageContext(bsbVerses);
  const routed = env.AI
    ? await runZeroProseRouter(env.AI, spans, engine, {
        chapterHint,
        precision,
        sourceLabel: "voice",
        passageContext,
      })
    : { plan: null };
  const plan = routed.plan;

  const todayIso = new Date().toISOString().slice(0, 10);
  const baseOpts = {
    dateIso: todayIso,
    precision,
    chapterHint,
    humanActor: auth.actor,
    aiActor: "ai:cf-gemma-4-26b",
    tag: "#voice",
    title: chapterHint ? `Voice Reflection — ${chapterHint}` : "Voice Reflection",
    bsbVerses,
  };

  const pending = await compileAndVerifyCapture(spans, plan, engine, { ...baseOpts, mode: "pending" });
  const verified = await compileAndVerifyCapture(spans, plan, engine, { ...baseOpts, mode: "verified" });
  const human = await compileAndVerifyCapture(spans, plan, engine, { ...baseOpts, mode: "human" });

  return noStoreJson({
    ok: true,
    routerModel: routed.model ?? ZERO_PROSE_ROUTER_MODEL,
    transcript,
    chapter: pending.chapter,
    precision: pending.precision,
    spans,
    plan,
    blocks: pending.blocks,
    verseBlocks: pending.verseBlocks,
    filtered: pending.filtered,
    leafPending: pending.leafFragment,
    leafVerified: verified.leafFragment,
    leafHuman: human.leafFragment,
    leafDocumentPending: pending.leafDocument,
    leafDocumentHuman: human.leafDocument,
    shareText: pending.shareText,
    proof: pending.proof,
    actor: auth.actor,
    dateIso: pending.dateIso,
    detectedNoteDate: pending.detectedNoteDate,
    fallbackUsed: pending.fallbackUsed,
    bsbGrounded: bsbVerses.length > 0,
    ...(routed.error ? { aiError: routed.error } : {}),
  });
}

async function handleOcr(request: Request, env: CaptureEnv): Promise<Response> {
  const csrfErr = checkSameOriginPost(request);
  if (csrfErr) return noStoreJson({ ok: false, error: csrfErr }, 403);
  const sizeErr = checkContentLength(request, MAX_OCR_REQUEST_BYTES);
  if (sizeErr) return sizeErr;

  const auth = await resolveVaultAuth(request, env, { requireAuth: true });
  if (!auth.ok) return noStoreJson({ ok: false, error: auth.error }, auth.status);
  if (
    !(await enforceRateLimit(env.OCR_LIMITER, `ocr:${auth.rateKey}`)) ||
    !(await enforceRateLimit(env.AI_LIMITER, `ai:${auth.rateKey}`))
  ) {
    return rateLimitedJson("Too many handwriting scans — wait a minute and try again.");
  }

  if (!env.AI) {
    return noStoreJson({ ok: false, error: "Cloudflare Workers AI binding is not configured." }, 503);
  }

  const body = (await request.json().catch(() => null)) as {
    pages?: unknown;
  } | null;

  if (!body || typeof body !== "object" || !Array.isArray(body.pages) || body.pages.length === 0) {
    return noStoreJson({ ok: false, error: "Expected JSON body with `pages: [{ page, dataUrl }]`." }, 400);
  }
  if (body.pages.length > MAX_OCR_PAGES) {
    return noStoreJson({ ok: false, error: `Maximum ${MAX_OCR_PAGES} pages per capture.` }, 413);
  }

  const validPages: Array<{ page: number; dataUrl: string }> = [];
  let totalChars = 0;
  for (let i = 0; i < body.pages.length; i++) {
    const item = body.pages[i] as { page?: unknown; dataUrl?: unknown } | null;
    const dataUrl = typeof item?.dataUrl === "string" ? item.dataUrl.trim() : "";
    if (!dataUrl || !VALID_IMAGE_DATA_URL_RE.test(dataUrl)) {
      return noStoreJson({ ok: false, error: `Invalid image payload on page ${i + 1}.` }, 400);
    }
    if (dataUrl.length > MAX_OCR_PAGE_CHARS) {
      return noStoreJson({ ok: false, error: `Page ${i + 1} exceeds the single-page image limit.` }, 413);
    }
    totalChars += dataUrl.length;
    if (totalChars > MAX_OCR_TOTAL_CHARS) {
      return noStoreJson({ ok: false, error: "Total image payload exceeds the 10 MB limit." }, 413);
    }
    const pageNum = typeof item?.page === "number" && Number.isInteger(item.page) && item.page > 0 ? item.page : i + 1;
    validPages.push({ page: pageNum, dataUrl });
  }

  try {
    const ocr = await runVisionHandwritingOcr(env.AI, validPages);
    if (ocr.lines.length === 0) {
      return noStoreJson({ ok: false, error: "No handwritten text detected on these pages." }, 422);
    }
    return noStoreJson({
      ok: true,
      model: ZERO_PROSE_ROUTER_MODEL,
      text: ocr.text,
      lines: ocr.lines,
      linePages: ocr.linePages,
      pageCount: validPages.length,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 160) : "Handwriting transcription failed.";
    console.error("[interleaf-capture] Vision OCR failed", err);
    return noStoreJson({ ok: false, error: `Handwriting transcription failed (${message}).` }, 502);
  }
}

async function handleRoute(
  request: Request,
  env: CaptureEnv,
  engine: InterleafEngine,
): Promise<Response> {
  const csrfErr = checkSameOriginPost(request);
  if (csrfErr) return noStoreJson({ ok: false, error: csrfErr }, 403);
  const sizeErr = checkContentLength(request, MAX_ROUTE_REQUEST_BYTES);
  if (sizeErr) return sizeErr;

  const auth = await resolveVaultAuth(request, env, { requireAuth: true });
  if (!auth.ok) return noStoreJson({ ok: false, error: auth.error }, auth.status);
  if (!(await enforceRateLimit(env.AI_LIMITER, `ai:${auth.rateKey}`))) {
    return rateLimitedJson();
  }

  const body = (await request.json().catch(() => null)) as {
    lines?: unknown;
    sourceKind?: unknown;
    chapterHint?: unknown;
    precision?: unknown;
    title?: unknown;
    tag?: unknown;
    pages?: unknown;
    paragraphs?: unknown;
  } | null;

  if (!body || typeof body !== "object" || !Array.isArray(body.lines)) {
    return noStoreJson({ ok: false, error: "Expected JSON body with `lines: string[]`." }, 400);
  }

  const rawLines = body.lines
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);

  if (rawLines.length === 0) {
    return noStoreJson({ ok: false, error: "No non-empty lines supplied." }, 422);
  }
  if (rawLines.length > MAX_SPANS_PER_REQUEST) {
    return noStoreJson(
      { ok: false, error: `Maximum ${MAX_SPANS_PER_REQUEST} lines per capture batch.` },
      413,
    );
  }
  if (rawLines.join("\n").length > MAX_TOTAL_CHARS) {
    return noStoreJson({ ok: false, error: "Payload exceeds character limit." }, 413);
  }

  const validSources = new Set<SourceModality>([
    "voice",
    "text",
    "supernote_rtr",
    "supernote_ink",
    "remarkable_text",
    "remarkable_rmdoc",
  ]);
  const sourceKind: SourceModality =
    typeof body.sourceKind === "string" && validSources.has(body.sourceKind as SourceModality)
      ? (body.sourceKind as SourceModality)
      : "text";
  const chapterHint =
    typeof body.chapterHint === "string" && body.chapterHint.trim()
      ? body.chapterHint.trim().slice(0, 120)
      : null;
  const precision = normalizePrecision(body.precision);
  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim().slice(0, 120)
      : "Captured Study Notes";
  const tag =
    typeof body.tag === "string"
      ? body.tag.trim()
      : sourceKind.startsWith("supernote")
        ? "#supernote"
        : sourceKind.startsWith("remarkable")
          ? "#remarkable"
          : "#capture";

  const pagesArr = Array.isArray(body.pages) ? body.pages : [];
  const paragraphsArr = Array.isArray(body.paragraphs) ? body.paragraphs : [];
  const extras = rawLines.map((_, idx) => ({
    ...(typeof pagesArr[idx] === "number" ? { page: pagesArr[idx] as number } : {}),
    ...(typeof paragraphsArr[idx] === "number" ? { paragraph: paragraphsArr[idx] as number } : {}),
  }));

  const spans = await createVerbatimSpans(rawLines, sourceKind, engine, extras);
  const bsbVerses = await loadWorkerBsbVerses(spans, engine, chapterHint, env);
  const passageContext = formatBsbPassageContext(bsbVerses);
  const routed = env.AI
    ? await runZeroProseRouter(env.AI, spans, engine, {
        chapterHint,
        precision,
        sourceLabel: sourceKind,
        passageContext,
      })
    : { plan: null };
  const plan = routed.plan;

  const todayIso = new Date().toISOString().slice(0, 10);
  const baseOpts = {
    dateIso: todayIso,
    precision,
    chapterHint,
    humanActor: auth.actor,
    aiActor: "ai:cf-gemma-4-26b",
    tag,
    title,
    bsbVerses,
  };

  const pending = await compileAndVerifyCapture(spans, plan, engine, { ...baseOpts, mode: "pending" });
  const verified = await compileAndVerifyCapture(spans, plan, engine, { ...baseOpts, mode: "verified" });
  const human = await compileAndVerifyCapture(spans, plan, engine, { ...baseOpts, mode: "human" });

  return noStoreJson({
    ok: true,
    routerModel: routed.model ?? ZERO_PROSE_ROUTER_MODEL,
    chapter: pending.chapter,
    precision: pending.precision,
    spans,
    plan,
    blocks: pending.blocks,
    verseBlocks: pending.verseBlocks,
    filtered: pending.filtered,
    leafPending: pending.leafFragment,
    leafVerified: verified.leafFragment,
    leafHuman: human.leafFragment,
    leafDocumentPending: pending.leafDocument,
    leafDocumentHuman: human.leafDocument,
    shareText: pending.shareText,
    proof: pending.proof,
    actor: auth.actor,
    dateIso: pending.dateIso,
    detectedNoteDate: pending.detectedNoteDate,
    fallbackUsed: pending.fallbackUsed,
    bsbGrounded: bsbVerses.length > 0,
    ...(routed.error ? { aiError: routed.error } : {}),
  });
}

async function handlePush(
  request: Request,
  env: CaptureEnv,
  engine: InterleafEngine,
): Promise<Response> {
  const csrfErr = checkSameOriginPost(request);
  if (csrfErr) return noStoreJson({ ok: false, error: csrfErr }, 403);
  const sizeErr = checkContentLength(request, MAX_PUSH_REQUEST_BYTES);
  if (sizeErr) return sizeErr;

  const auth = await resolveVaultAuth(request, env, { requireAuth: true });
  if (!auth.ok) return noStoreJson({ ok: false, error: auth.error }, auth.status);
  if (!(await enforceRateLimit(env.AI_LIMITER, `push:${auth.rateKey}`))) {
    return rateLimitedJson();
  }

  const body = (await request.json().catch(() => null)) as { leafFragment?: unknown } | null;
  const fragment = typeof body?.leafFragment === "string" ? body.leafFragment.trim() : "";
  if (!fragment) {
    return noStoreJson({ ok: false, error: "Empty .leaf fragment." }, 422);
  }
  if (fragment.length > MAX_PUSH_REQUEST_BYTES) {
    return noStoreJson({ ok: false, error: "Fragment exceeds the single-save limit." }, 413);
  }

  // Validate syntax & v11n bounds before touching the stateful Interleaf Vault!
  const probeDoc = `v11n eng\nby ${auth.actor}\n\n${fragment}\n`;
  const parsed = engine.parse(probeDoc);
  const errors = parsed.diagnostics.filter((d) => d.severity === "error");
  if (errors.length > 0) {
    return noStoreJson(
      {
        ok: false,
        error: "Refusing to push invalid .leaf syntax.",
        diagnostics: errors.map((e) => `${e.code}: ${e.message}`),
      },
      422,
    );
  }

  const upstream = await pushFragmentToVault(request, env, `${fragment}\n`);
  const upstreamText = await upstream.text();
  return new Response(upstreamText, {
    status: upstream.status,
    headers: {
      "content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function resolveEmailIngestDomain(request: Request, env: CaptureEnv): {
  domain: string;
  configured: boolean;
} {
  const explicit = env.EMAIL_INGEST_DOMAIN?.trim().toLowerCase();
  if (explicit) return { domain: explicit, configured: true };
  try {
    const host = new URL(request.url).hostname.toLowerCase();
    if (host.startsWith("capture.") && host.length > "capture.".length) {
      return { domain: `in.${host.slice("capture.".length)}`, configured: false };
    }
    if (host && host !== "localhost" && !/^\d+(?:\.\d+){3}$/.test(host)) {
      return { domain: `in.${host}`, configured: false };
    }
  } catch {
    // ignore malformed URL
  }
  return { domain: "in.localhost", configured: false };
}

async function handleEmailSettings(
  request: Request,
  env: CaptureEnv,
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "POST" && method !== "DELETE") {
    return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
  }
  if (method !== "GET") {
    const csrfErr = checkSameOriginPost(request);
    if (csrfErr) return noStoreJson({ ok: false, error: csrfErr }, 403);
  }

  const auth = await resolveVaultAuth(request, env, { requireAuth: true });
  if (!auth.ok) return noStoreJson({ ok: false, error: auth.error }, auth.status);
  if (!env.VAULT) {
    return noStoreJson({ ok: false, error: "Vault service binding is not configured." }, 503);
  }

  const upstream = await proxyEmailIngestManagement(request, env, method);
  const data = (await upstream.json().catch(() => null)) as Record<string, unknown> | null;
  if (!upstream.ok || !data) {
    return noStoreJson(
      { ok: false, error: (data?.error as string | undefined) ?? "Email ingest request failed." },
      upstream.status,
    );
  }

  const { domain, configured } = resolveEmailIngestDomain(request, env);
  const token = typeof data.token === "string" && data.token ? data.token : null;
  return noStoreJson(
    {
      ok: true,
      ...data,
      emailDomain: domain,
      emailRoutingConfigured: configured,
      address: token ? `${token}@${domain}` : null,
    },
    upstream.status,
  );
}

async function handleEmailSimulate(
  request: Request,
  env: CaptureEnv,
  engine: InterleafEngine,
): Promise<Response> {
  const csrfErr = checkSameOriginPost(request);
  if (csrfErr) return noStoreJson({ ok: false, error: csrfErr }, 403);
  const sizeErr = checkContentLength(request, MAX_INBOUND_EMAIL_BYTES);
  if (sizeErr) return sizeErr;

  const auth = await resolveVaultAuth(request, env, { requireAuth: true });
  if (!auth.ok) return noStoreJson({ ok: false, error: auth.error }, auth.status);
  if (!env.VAULT) {
    return noStoreJson({ ok: false, error: "Vault service binding is not configured." }, 503);
  }

  // Fetch the caller's own active ingest capability token so simulation can ONLY target their own vault.
  const settingsRes = await proxyEmailIngestManagement(request, env, "GET");
  const settings = (await settingsRes.json().catch(() => null)) as {
    enabled?: boolean;
    token?: string | null;
    error?: string;
  } | null;
  if (!settingsRes.ok || !settings?.enabled || !settings.token) {
    return noStoreJson(
      { ok: false, error: "Enable your Email-to-.leaf address first before sending a test email." },
      400,
    );
  }

  const { domain } = resolveEmailIngestDomain(request, env);
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  let rawEml: string | Uint8Array = "";
  let plusTag = "";

  if (contentType.includes("application/json")) {
    const body = (await request.json().catch(() => null)) as {
      rawEml?: unknown;
      subject?: unknown;
      body?: unknown;
      from?: unknown;
      tag?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return noStoreJson({ ok: false, error: "Invalid JSON body." }, 400);
    }
    if (typeof body.tag === "string" && body.tag.trim()) {
      const cleaned = body.tag.trim().toLowerCase().replace(/^#+/, "").replace(/[^a-z0-9_-]+/g, "");
      if (cleaned) plusTag = `+${cleaned.slice(0, 32)}`;
    }
    if (typeof body.rawEml === "string" && body.rawEml.trim()) {
      rawEml = body.rawEml;
    } else {
      const subject =
        typeof body.subject === "string" && body.subject.trim()
          ? body.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 160)
          : "Romans 8";
      const from =
        typeof body.from === "string" && body.from.trim()
          ? body.from.replace(/[\r\n]+/g, " ").trim().slice(0, 120)
          : "notes@example.com";
      const textBody = typeof body.body === "string" ? body.body.trim() : "";
      if (!textBody) {
        return noStoreJson({ ok: false, error: "Provide either `rawEml` or non-empty `body`." }, 422);
      }
      const msgId = `<sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@${domain}>`;
      rawEml = [
        `From: ${from}`,
        `To: ${settings.token}${plusTag}@${domain}`,
        `Subject: ${subject}`,
        `Date: ${new Date().toUTCString()}`,
        `Message-ID: ${msgId}`,
        `Content-Type: text/plain; charset="utf-8"`,
        "",
        textBody,
        "",
      ].join("\r\n");
    }
  } else {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.byteLength === 0) {
      return noStoreJson({ ok: false, error: "Empty .eml payload." }, 422);
    }
    rawEml = bytes;
  }

  const recipient = `${settings.token}${plusTag}@${domain}`;
  const result = await ingestRawEmail(rawEml, recipient, env, engine);
  const status =
    result.ok || result.status === "skipped" || result.status === "unsupported"
      ? 200
      : result.status === "rate_limited"
        ? 429
        : result.status === "rejected"
          ? 401
          : 500;
  return noStoreJson(result, status);
}

export async function handleCaptureFetch(
  request: Request,
  env: CaptureEnv,
  engineOverride?: InterleafEngine,
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/health") {
    const engine = getWorkerEngine(engineOverride);
    return noStoreJson({
      ok: true,
      service: "interleaf-capture",
      books: engine.booksCatalog().length,
      aiBound: Boolean(env.AI),
      vaultBound: Boolean(env.VAULT),
      emailIngestConfigured: Boolean(env.EMAIL_INGEST_DOMAIN?.trim()),
    });
  }

  if (path === "/auth/login") {
    if (!(await enforceRateLimit(env.AUTH_LIMITER, `auth:${clientIpKey(request)}`))) {
      return rateLimitedJson("Too many sign-in attempts — wait a minute and try again.");
    }
    return handleOAuthLogin(request);
  }
  if (path === "/auth/callback") {
    if (!(await enforceRateLimit(env.AUTH_LIMITER, `auth:${clientIpKey(request)}`))) {
      return rateLimitedJson("Too many sign-in attempts — wait a minute and try again.");
    }
    return handleOAuthCallback(request, env);
  }
  if (path === "/auth/logout") {
    return handleOAuthLogout(request);
  }

  if (path === "/api/capture/me") {
    if (request.method !== "GET") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
    const auth = await resolveVaultAuth(request, env, { requireAuth: false });
    if (!auth.ok) return noStoreJson({ ok: false, signedIn: false }, auth.status);
    return noStoreJson({
      ok: true,
      signedIn: auth.signedIn,
      actor: auth.actor,
      aiAvailable: Boolean(env.AI),
      vaultAvailable: Boolean(env.VAULT),
      emailIngestConfigured: Boolean(env.EMAIL_INGEST_DOMAIN?.trim()),
    });
  }

  if (path === "/api/capture/email") {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    return handleEmailSettings(request, env);
  }

  if (path === "/api/capture/email/simulate") {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (request.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
    return handleEmailSimulate(request, env, getWorkerEngine(engineOverride));
  }

  if (path === "/api/capture/transcribe") {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (request.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
    return handleTranscribe(request, env, getWorkerEngine(engineOverride));
  }

  if (path === "/api/capture/ocr") {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (request.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
    return handleOcr(request, env);
  }

  if (path === "/api/capture/route") {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (request.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
    return handleRoute(request, env, getWorkerEngine(engineOverride));
  }

  if (path === "/api/capture/push") {
    if (request.method === "OPTIONS") return new Response(null, { status: 204 });
    if (request.method !== "POST") return noStoreJson({ ok: false, error: "Method not allowed." }, 405);
    return handlePush(request, env, getWorkerEngine(engineOverride));
  }

  if (env.ASSETS) {
    const res = await env.ASSETS.fetch(request);
    const ct = (res.headers.get("content-type") ?? "").toLowerCase();
    return withSecurityHeaders(res, ct.includes("text/html"));
  }
  return new Response("Not Found", { status: 404 });
}

export default {
  fetch(request: Request, env: CaptureEnv): Promise<Response> {
    return handleCaptureFetch(request, env);
  },
  async email(
    message: InboundEmailMessageLike,
    env: CaptureEnv,
    ctx: { waitUntil(p: Promise<unknown>): void },
  ): Promise<void> {
    const task = handleCaptureEmail(message, env, getWorkerEngine());
    ctx.waitUntil(task);
    await task;
  },
};
