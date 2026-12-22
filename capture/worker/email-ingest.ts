import type { InterleafEngine } from "../../packages/interleaf/index.js";
import { parseEmailIngestAddress } from "../../worker/auth/clients.js";
import {
  extractBsbChapterTargets,
  formatBsbPassageContext,
  loadBsbVersesForTargets,
} from "../src/core/bsb-grounding.js";
import { compileAndVerifyCapture } from "../src/core/compiler.js";
import {
  extractEmbeddedPdfJpegs,
  parseMimeEmail,
  type EmailAttachment,
} from "../src/core/email-mime.js";
import { encodeRgbaToGrayscalePng } from "../src/core/png-encode.js";
import { parseRemarkableRmdoc, parseRemarkableText } from "../src/core/remarkable.js";
import { parseSupernoteBinary } from "../src/core/supernote.js";
import type { BsbVerse, SourceModality } from "../src/core/types.js";
import {
  createVerbatimSpans,
  scanCanonicalRefs,
  sha256Hex,
  splitRawSegmentsWithParagraphs,
} from "../src/core/verbatim.js";
import {
  bytesToBase64,
  FALLBACK_ROUTER_MODEL,
  runVisionHandwritingOcr,
  runWhisperTranscribe,
  runZeroProseRouter,
  type VisionOcrPageInput,
} from "./ai-router.js";
import { enforceRateLimit, type CaptureEnv } from "./auth.js";

const SERVICE_VAULT_ORIGIN = "https://account.route.bible";
export const MAX_INBOUND_EMAIL_BYTES = 15 * 1024 * 1024;
const MAX_EMAIL_OCR_PAGES = 8;
const MAX_EMAIL_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_EMAIL_SPANS = 80;
const MAX_EMAIL_CHARS = 36_000;

export interface InboundEmailMessageLike {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize?: number;
  setReject(reason: string): void;
}

export type EmailIngestOutcomeStatus =
  | "ingested"
  | "duplicate"
  | "skipped"
  | "unsupported"
  | "rejected"
  | "rate_limited"
  | "error";

export interface EmailIngestResult {
  readonly ok: boolean;
  readonly status: EmailIngestOutcomeStatus;
  readonly rejectReason?: string;
  readonly actor?: string;
  readonly subject?: string;
  readonly from?: string;
  readonly sourceKind?: SourceModality;
  readonly chapterHint?: string | null;
  readonly added?: number;
  readonly rev?: number;
  readonly duplicate?: boolean;
  readonly leafFragment?: string;
  readonly detail?: string;
  readonly proofPassed?: boolean;
}

function extractSenderDisplay(rawFrom: string): string {
  const s = rawFrom.replace(/[\r\n\t]+/g, " ").trim();
  const angle = /<([^<>]+)>/.exec(s);
  const addr = angle ? angle[1]!.trim() : s;
  return addr.slice(0, 120);
}

function detectSubjectChapterHint(cleanedSubject: string, engine: InterleafEngine): string | null {
  if (!cleanedSubject.trim()) return null;
  const direct = engine.parseRef(cleanedSubject.trim());
  if (direct) return direct.canonical;
  const scanned = scanCanonicalRefs(cleanedSubject, engine);
  return scanned[0] ?? null;
}

function combineTags(
  plusTag: string | null,
  subjectTags: readonly string[],
  fallbackTag: string,
): string {
  const tags: string[] = [];
  const push = (raw: string | null | undefined) => {
    if (!raw) return;
    const cleaned = raw.trim().toLowerCase().replace(/^#+/, "").replace(/[^a-z0-9_-]+/g, "");
    if (!cleaned || !/^[a-z]/.test(cleaned)) return;
    const tag = `#${cleaned.slice(0, 32)}`;
    if (!tags.includes(tag) && tags.length < 3) tags.push(tag);
  };
  push(plusTag);
  for (const t of subjectTags) push(t);
  if (tags.length === 0) push(fallbackTag);
  return tags.join(" ");
}

function bitmapHasInk(rgba: Uint8ClampedArray): boolean {
  for (let p = 3; p < rgba.length; p += 16) {
    if (rgba[p]! > 0) return true;
  }
  return false;
}

function imageMimeFromAttachment(att: EmailAttachment): string {
  const ct = att.contentType.toLowerCase();
  if (ct === "image/png" || ct === "image/jpeg" || ct === "image/webp") return ct;
  const lower = att.filename.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

async function resolveVaultToken(
  tokenRaw: string,
  env: CaptureEnv,
): Promise<{ ok: true; userId: string; actor: string } | { ok: false; status: number; error: string }> {
  if (!env.VAULT) {
    return { ok: false, status: 503, error: "Vault service binding is not configured." };
  }
  const res = await env.VAULT.fetch(
    new Request(`${SERVICE_VAULT_ORIGIN}/v1/ingest/email/resolve`, {
      method: "GET",
      headers: {
        "x-interleaf-ingest-token": tokenRaw,
        accept: "application/json",
      },
    }),
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: string } | null;
    return { ok: false, status: res.status, error: err?.error ?? "Invalid or revoked ingest address." };
  }
  const data = (await res.json()) as { userId?: string; actor?: string };
  const rawActor = typeof data.actor === "string" ? data.actor.trim() : "";
  const validActor =
    /^human:[A-Za-z0-9._-]+$/.test(rawActor) || /^human:"(?:[^"\\]|\\.)+"$/.test(rawActor);
  return {
    ok: true,
    userId: data.userId ?? "",
    actor: validActor ? rawActor : "human:reader",
  };
}

async function logVaultOutcome(
  tokenRaw: string,
  env: CaptureEnv,
  payload: {
    status: "skipped" | "unsupported" | "error" | "duplicate";
    subject: string;
    from: string;
    sourceKind: string;
    detail: string;
  },
): Promise<void> {
  if (!env.VAULT) return;
  try {
    await env.VAULT.fetch(
      new Request(`${SERVICE_VAULT_ORIGIN}/v1/ingest/email/log`, {
        method: "POST",
        headers: {
          "x-interleaf-ingest-token": tokenRaw,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      }),
    );
  } catch {
    // Best-effort diagnostic logging only
  }
}

async function readStreamBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/**
 * Core Email-to-.leaf ingestion pipeline.
 * Used both by Cloudflare Email Routing (`handleCaptureEmail`) and local/UI `.eml` simulation.
 */
export async function ingestRawEmail(
  rawEmail: Uint8Array | string,
  recipientHeader: string,
  env: CaptureEnv,
  engine: InterleafEngine,
  options: { envelopeFrom?: string } = {},
): Promise<EmailIngestResult> {
  const parsedAddr = parseEmailIngestAddress(recipientHeader);
  if (!parsedAddr) {
    return {
      ok: false,
      status: "rejected",
      rejectReason: "Unknown Interleaf ingest address.",
      detail: "Unknown Interleaf ingest address.",
    };
  }

  const rawBytes = typeof rawEmail === "string" ? new TextEncoder().encode(rawEmail) : rawEmail;
  if (rawBytes.byteLength === 0) {
    return { ok: false, status: "skipped", detail: "Empty email payload." };
  }
  if (rawBytes.byteLength > MAX_INBOUND_EMAIL_BYTES) {
    return {
      ok: false,
      status: "rejected",
      rejectReason: "Email exceeds the 15 MB Interleaf Capture limit.",
      detail: "Email exceeds the 15 MB Interleaf Capture limit.",
    };
  }

  const resolved = await resolveVaultToken(parsedAddr.token.raw, env);
  if (!resolved.ok) {
    return {
      ok: false,
      status: resolved.status === 401 ? "rejected" : "error",
      rejectReason: resolved.error,
      detail: resolved.error,
    };
  }

  if (!(await enforceRateLimit(env.AI_LIMITER, `email:${resolved.userId || resolved.actor}`))) {
    return {
      ok: false,
      status: "rate_limited",
      actor: resolved.actor,
      detail: "Email ingest rate limit reached — wait a minute and retry.",
    };
  }

  const parsed = parseMimeEmail(rawBytes);
  const subjectLabel = parsed.cleanedSubject || parsed.subject || "Emailed Study Notes";
  const senderLabel = extractSenderDisplay(parsed.from || options.envelopeFrom || "");
  const chapterHint = detectSubjectChapterHint(parsed.cleanedSubject, engine);
  const fromRemarkable = /remarkable\.com/i.test(senderLabel);

  const lines: string[] = [];
  const lineExtras: Array<{ page?: number; paragraph?: number }> = [];
  const ocrPages: VisionOcrPageInput[] = [];
  let sourceKind: SourceModality = fromRemarkable ? "remarkable_text" : "text";
  let hadUnsupportedVectorPdf = false;
  let usedVisionOcr = false;
  let usedWhisper = false;
  let pageCounter = 0;

  // 1. Extract structured/text attachments first so Supernote, reMarkable, images, and audio are first-class
  for (const att of parsed.attachments) {
    if (att.kind === "supernote") {
      try {
        const sn = parseSupernoteBinary(att.bytes, { decodeBitmaps: true });
        if (sn.hasRecognitionText && sn.textElements.length > 0) {
          sourceKind = "supernote_rtr";
          for (const elem of sn.textElements) {
            if (elem.text.trim()) {
              lines.push(elem.text.trim());
              lineExtras.push({ page: elem.page });
            }
          }
        } else if (sn.bitmaps.length > 0) {
          sourceKind = "supernote_ink";
          for (const bmp of sn.bitmaps) {
            if (ocrPages.length >= MAX_EMAIL_OCR_PAGES) break;
            if (!bitmapHasInk(bmp.rgba)) continue;
            const pngBytes = await encodeRgbaToGrayscalePng(bmp.rgba, bmp.width, bmp.height);
            ocrPages.push({
              page: ++pageCounter,
              dataUrl: `data:image/png;base64,${bytesToBase64(pngBytes)}`,
            });
          }
        }
      } catch {
        // Ignore malformed .note attachment and continue checking other parts
      }
      continue;
    }

    if (att.kind === "remarkable_rmdoc") {
      try {
        const rm = await parseRemarkableRmdoc(att.bytes);
        if (rm.lines.length > 0) {
          sourceKind = "remarkable_rmdoc";
          for (const ln of rm.lines) {
            lines.push(ln);
            lineExtras.push({});
          }
        } else if (rm.hasRawStrokePages) {
          hadUnsupportedVectorPdf = true;
        }
      } catch {
        // Ignore malformed .rmdoc
      }
      continue;
    }

    if (att.kind === "text") {
      const decoded = new TextDecoder("utf-8", { fatal: false }).decode(att.bytes);
      const parsedTxt = parseRemarkableText(decoded);
      if (parsedTxt.lines.length > 0) {
        if (fromRemarkable || /remarkable/i.test(att.filename)) sourceKind = "remarkable_text";
        for (const ln of parsedTxt.lines) {
          lines.push(ln);
          lineExtras.push({});
        }
      }
      continue;
    }

    if (att.kind === "image") {
      // Skip tiny inline tracking pixels / email-signature logos (< 4 KB or inline GIF) when body prose exists
      const isSignatureIcon =
        att.inline &&
        Boolean(parsed.cleanedBody) &&
        (att.contentType === "image/gif" || att.bytes.byteLength < 4096);
      if (!isSignatureIcon && ocrPages.length < MAX_EMAIL_OCR_PAGES) {
        const mime = imageMimeFromAttachment(att);
        ocrPages.push({
          page: ++pageCounter,
          dataUrl: `data:${mime};base64,${bytesToBase64(att.bytes)}`,
        });
      }
      continue;
    }

    if (att.kind === "pdf") {
      const embeddedJpegs = extractEmbeddedPdfJpegs(att.bytes, MAX_EMAIL_OCR_PAGES - ocrPages.length);
      if (embeddedJpegs.length > 0) {
        for (const jpg of embeddedJpegs) {
          if (ocrPages.length >= MAX_EMAIL_OCR_PAGES) break;
          ocrPages.push({
            page: ++pageCounter,
            dataUrl: `data:image/jpeg;base64,${bytesToBase64(jpg)}`,
          });
        }
      } else {
        hadUnsupportedVectorPdf = true;
      }
      continue;
    }

    if (att.kind === "audio") {
      if (att.bytes.byteLength <= MAX_EMAIL_AUDIO_BYTES && env.AI) {
        try {
          const transcript = await runWhisperTranscribe(env.AI, att.bytes, chapterHint);
          if (transcript) {
            sourceKind = "voice";
            usedWhisper = true;
            for (const seg of splitRawSegmentsWithParagraphs(transcript, "voice")) {
              lines.push(seg.text);
              lineExtras.push({ paragraph: seg.paragraph });
            }
          }
        } catch {
          // Continue with other attachments/body if Whisper fails
        }
      }
      continue;
    }
  }

  // 2. Run Vision OCR if image pages or Supernote ink bitmaps were attached
  if (ocrPages.length > 0) {
    if (!env.AI) {
      const detail = "Handwriting OCR is unavailable (Workers AI binding not configured).";
      await logVaultOutcome(parsedAddr.token.raw, env, {
        status: "error",
        subject: subjectLabel,
        from: senderLabel,
        sourceKind,
        detail,
      });
      return { ok: false, status: "error", actor: resolved.actor, subject: subjectLabel, from: senderLabel, detail };
    }
    if (!(await enforceRateLimit(env.OCR_LIMITER, `email-ocr:${resolved.userId || resolved.actor}`))) {
      return {
        ok: false,
        status: "rate_limited",
        actor: resolved.actor,
        subject: subjectLabel,
        from: senderLabel,
        detail: "Handwriting scan rate limit reached — wait a minute and retry.",
      };
    }
    try {
      const ocr = await runVisionHandwritingOcr(env.AI, ocrPages);
      if (ocr.lines.length > 0) {
        usedVisionOcr = true;
        for (let i = 0; i < ocr.lines.length; i++) {
          lines.push(ocr.lines[i]!);
          lineExtras.push({ page: ocr.linePages[i] });
        }
      }
    } catch (err) {
      const detail = `Handwriting OCR failed (${err instanceof Error ? err.message.slice(0, 120) : "error"}).`;
      await logVaultOutcome(parsedAddr.token.raw, env, {
        status: "error",
        subject: subjectLabel,
        from: senderLabel,
        sourceKind,
        detail,
      });
      return { ok: false, status: "error", actor: resolved.actor, subject: subjectLabel, from: senderLabel, detail };
    }
  }

  // 3. Extract cleaned email body prose (always included if non-empty, placed before attachment lines
  //    when it provides passage headings/context, or as the primary input for plain/forwarded emails)
  if (parsed.cleanedBody) {
    const bodySegs = splitRawSegmentsWithParagraphs(parsed.cleanedBody, "lines");
    if (lines.length === 0) {
      for (const seg of bodySegs) {
        lines.push(seg.text);
        lineExtras.push({ paragraph: seg.paragraph });
      }
    } else if (bodySegs.length > 0 && bodySegs.length <= 12) {
      // Prepend concise body notes/headings alongside attachment OCR lines
      const prependedLines = bodySegs.map((s) => s.text);
      const prependedExtras = bodySegs.map((s) => ({ paragraph: s.paragraph }));
      lines.unshift(...prependedLines);
      lineExtras.unshift(...prependedExtras);
    }
  }

  if (lines.length === 0) {
    if (hadUnsupportedVectorPdf) {
      const detail = "Vector PDF/stroke export is not yet rasterized — resend from reMarkable as PNG or Text.";
      await logVaultOutcome(parsedAddr.token.raw, env, {
        status: "unsupported",
        subject: subjectLabel,
        from: senderLabel,
        sourceKind,
        detail,
      });
      return {
        ok: false,
        status: "unsupported",
        actor: resolved.actor,
        subject: subjectLabel,
        from: senderLabel,
        sourceKind,
        detail,
      };
    }
    const detail = "No readable text or supported attachments found in email.";
    await logVaultOutcome(parsedAddr.token.raw, env, {
      status: "skipped",
      subject: subjectLabel,
      from: senderLabel,
      sourceKind,
      detail,
    });
    return {
      ok: false,
      status: "skipped",
      actor: resolved.actor,
      subject: subjectLabel,
      from: senderLabel,
      sourceKind,
      detail,
    };
  }

  // Enforce hard character and span ceilings matching HTTP `/api/capture/route`
  const boundedLines: string[] = [];
  const boundedExtras: Array<{ page?: number; paragraph?: number }> = [];
  let charTotal = 0;
  for (let i = 0; i < lines.length && boundedLines.length < MAX_EMAIL_SPANS; i++) {
    const ln = lines[i]!;
    if (charTotal + ln.length > MAX_EMAIL_CHARS) break;
    boundedLines.push(ln);
    boundedExtras.push(lineExtras[i] ?? {});
    charTotal += ln.length + 1;
  }

  const spans = await createVerbatimSpans(boundedLines, sourceKind, engine, boundedExtras);
  const targets = extractBsbChapterTargets(spans, engine, chapterHint);
  const bsbVerses: BsbVerse[] =
    env.VAULT && targets.length > 0
      ? await loadBsbVersesForTargets(targets, (url) => env.VAULT!.fetch(new Request(url)))
      : [];
  const passageContext = formatBsbPassageContext(bsbVerses);

  const routed = env.AI
    ? await runZeroProseRouter(env.AI, spans, engine, {
        chapterHint,
        precision: "verse",
        sourceLabel: sourceKind,
        passageContext,
      })
    : { plan: null };

  const defaultTag = sourceKind.startsWith("supernote")
    ? "#supernote"
    : sourceKind.startsWith("remarkable")
      ? "#remarkable"
      : sourceKind === "voice"
        ? "#voice"
        : "#email";
  const tag = combineTags(parsedAddr.tag, parsed.subjectTags, defaultTag);

  // Honest provenance: record the exact AI model when AI ran, or `tool:email` when purely deterministic
  const aiActor =
    routed.plan !== null
      ? routed.model === FALLBACK_ROUTER_MODEL
        ? "ai:cf-mistral-small-3.1"
        : "ai:cf-gemma-4-26b"
      : usedVisionOcr
        ? "ai:cf-gemma-4-26b"
        : usedWhisper
          ? "ai:cf-whisper-large-v3-turbo"
          : "tool:email";

  const dateIso = parsed.dateIso ?? new Date().toISOString().slice(0, 10);
  const compiled = await compileAndVerifyCapture(spans, routed.plan, engine, {
    dateIso,
    mode: "pending",
    precision: "verse",
    chapterHint,
    humanActor: resolved.actor,
    aiActor,
    tag,
    title: subjectLabel,
    bsbVerses,
  });

  if (!compiled.leafFragment.trim()) {
    const detail = "No Scripture notes detected after filtering clutter.";
    await logVaultOutcome(parsedAddr.token.raw, env, {
      status: "skipped",
      subject: subjectLabel,
      from: senderLabel,
      sourceKind,
      detail,
    });
    return {
      ok: false,
      status: "skipped",
      actor: resolved.actor,
      subject: subjectLabel,
      from: senderLabel,
      sourceKind,
      chapterHint,
      detail,
      proofPassed: compiled.proof.passed,
    };
  }

  if (!compiled.proof.passed) {
    const detail = `Proof check failed (${compiled.proof.diagnostics[0] ?? "byte-identity check"}).`;
    await logVaultOutcome(parsedAddr.token.raw, env, {
      status: "error",
      subject: subjectLabel,
      from: senderLabel,
      sourceKind,
      detail,
    });
    return {
      ok: false,
      status: "error",
      actor: resolved.actor,
      subject: subjectLabel,
      from: senderLabel,
      sourceKind,
      detail,
      proofPassed: false,
    };
  }

  // Deterministic idempotency key from Message-ID (or raw email hash) prevents duplicate inserts on SMTP retry
  const dedupSeed = parsed.messageId
    ? `msg:${parsed.messageId}`
    : `raw:${await sha256Hex(new TextDecoder("latin1").decode(rawBytes))}`;
  const idempotencyKey = `email:${(await sha256Hex(dedupSeed)).slice(0, 32)}`;

  const noteCount = compiled.proof.keptNoteSpans;
  const xrefCount = compiled.proof.keptXrefSpans;
  const summaryParts: string[] = [];
  if (noteCount > 0) summaryParts.push(`${noteCount} ${noteCount === 1 ? "note" : "notes"}`);
  if (xrefCount > 0) summaryParts.push(`${xrefCount} ${xrefCount === 1 ? "xref" : "xrefs"}`);
  const detailSummary = `${summaryParts.join(", ") || "fragment"} proposed`;

  const pushRes = await env.VAULT!.fetch(
    new Request(`${SERVICE_VAULT_ORIGIN}/v1/ingest/email/push`, {
      method: "POST",
      headers: {
        "x-interleaf-ingest-token": parsedAddr.token.raw,
        "content-type": "text/plain; charset=utf-8",
        "idempotency-key": idempotencyKey,
        "x-interleaf-email-subject": encodeURIComponent(subjectLabel),
        "x-interleaf-email-from": encodeURIComponent(senderLabel),
        "x-interleaf-email-source": sourceKind,
        "x-interleaf-email-detail": encodeURIComponent(detailSummary),
      },
      body: compiled.leafFragment,
    }),
  );

  const pushJson = (await pushRes.json().catch(() => null)) as {
    ok?: boolean;
    rev?: number;
    added?: number;
    duplicate?: boolean;
    error?: string;
  } | null;

  if (!pushRes.ok || !pushJson?.ok) {
    return {
      ok: false,
      status: "error",
      actor: resolved.actor,
      subject: subjectLabel,
      from: senderLabel,
      sourceKind,
      leafFragment: compiled.leafFragment,
      detail: pushJson?.error ?? `Vault push failed (${pushRes.status}).`,
      proofPassed: compiled.proof.passed,
    };
  }

  const isDup = Boolean(pushJson.duplicate);
  return {
    ok: true,
    status: isDup ? "duplicate" : "ingested",
    actor: resolved.actor,
    subject: subjectLabel,
    from: senderLabel,
    sourceKind,
    chapterHint,
    added: pushJson.added ?? 0,
    rev: pushJson.rev,
    duplicate: isDup,
    leafFragment: compiled.leafFragment,
    detail: isDup ? "Already ingested (duplicate Message-ID or content)." : detailSummary,
    proofPassed: compiled.proof.passed,
  };
}

/**
 * Cloudflare Email Routing handler (`export default { fetch, email }`).
 * Rejects invalid/revoked recipient addresses at SMTP time so unknown spam never triggers Workers AI.
 */
export async function handleCaptureEmail(
  message: InboundEmailMessageLike,
  env: CaptureEnv,
  engine: InterleafEngine,
): Promise<EmailIngestResult> {
  if (typeof message.rawSize === "number" && message.rawSize > MAX_INBOUND_EMAIL_BYTES) {
    message.setReject("Email exceeds the 15 MB Interleaf Capture limit.");
    return {
      ok: false,
      status: "rejected",
      rejectReason: "Email exceeds the 15 MB Interleaf Capture limit.",
    };
  }

  // Validate recipient shape BEFORE streaming raw bytes
  if (!parseEmailIngestAddress(message.to)) {
    message.setReject("Unknown Interleaf ingest address.");
    return {
      ok: false,
      status: "rejected",
      rejectReason: "Unknown Interleaf ingest address.",
    };
  }

  const rawBytes = await readStreamBounded(message.raw, MAX_INBOUND_EMAIL_BYTES);
  if (!rawBytes) {
    message.setReject("Email exceeds the 15 MB Interleaf Capture limit.");
    return {
      ok: false,
      status: "rejected",
      rejectReason: "Email exceeds the 15 MB Interleaf Capture limit.",
    };
  }

  const result = await ingestRawEmail(rawBytes, message.to, env, engine, {
    envelopeFrom: message.from,
  });
  if (result.status === "rejected") {
    message.setReject(result.rejectReason ?? "Invalid or revoked Interleaf ingest address.");
  }
  return result;
}
