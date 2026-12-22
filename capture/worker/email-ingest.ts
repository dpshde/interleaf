import PostalMime from "postal-mime";
import type { InterleafEngine } from "../../packages/interleaf/index.js";
import { parseEmailIngestAddress } from "../../worker/auth/clients.js";
import type { SourceModality } from "../src/core/types.js";
import {
  scanCanonicalRefs,
  sha256Hex,
  splitRawSegmentsWithParagraphs,
} from "../src/core/verbatim.js";
import {
  bytesToBase64,
  runVisionHandwritingOcr,
  runWhisperTranscribe,
  type VisionOcrPageInput,
} from "./ai-router.js";
import { enforceRateLimit, type CaptureEnv } from "./auth.js";
import {
  MAX_SPANS_PER_REQUEST,
  MAX_TOTAL_CHARS,
  routeAndCompileCapture,
} from "./pipeline.js";

const SERVICE_VAULT_ORIGIN = "https://account.route.bible";
export const MAX_INBOUND_EMAIL_BYTES = 15 * 1024 * 1024;
const MAX_EMAIL_OCR_PAGES = 8;
const MAX_EMAIL_AUDIO_BYTES = 12 * 1024 * 1024;

export interface InboundEmailMessageLike {
  readonly from: string;
  readonly to: string;
  readonly headers: Headers;
  readonly raw: ReadableStream<Uint8Array>;
  readonly rawSize?: number;
  setReject(reason: string): void;
}

export type EmailIngestStatus =
  | "ingested"
  | "duplicate"
  | "skipped"
  | "unsupported"
  | "rejected"
  | "rate_limited"
  | "error";

export interface EmailIngestResult {
  readonly ok: boolean;
  readonly status: EmailIngestStatus;
  readonly rejectReason?: string;
  readonly actor?: string;
  readonly sourceKind?: SourceModality;
  readonly added?: number;
  readonly rev?: number;
  readonly duplicate?: boolean;
  readonly leafFragment?: string;
  readonly detail?: string;
  readonly proofPassed?: boolean;
}

const SIGNATURE_LINE_RE =
  /^(?:sent from my (?:remarkable|iphone|ipad|android|supernote|kindle|mobile|pixel|galaxy)|sent via remarkable|get outlook for |sent from mail for windows|this email was sent from a remarkable)/i;
const FORWARD_BANNER_RE = /^(?:-{2,}\s*forwarded message\s*-{2,}|begin forwarded message:)\s*$/i;
const FORWARD_META_RE = /^(?:from|to|cc|date|sent|subject):\s+.+$/i;
const REPLY_DIVIDER_RE = /^(?:on\s+.{6,120}\s+wrote:| _{10,}|_{10,}|-{4,}\s*original message\s*-{4,})\s*$/i;

export function htmlToPlainText(html: string): string {
  const stripped = html
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:p|div|h[1-6]|tr|blockquote|section|article)>/gi, "\n\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/li>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return stripped
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&ldquo;/gi, "\u201c")
    .replace(/&rdquo;/gi, "\u201d")
    .replace(/&lsquo;/gi, "\u2018")
    .replace(/&rsquo;/gi, "\u2019")
    .replace(/&mdash;/gi, "\u2014")
    .replace(/&ndash;/gi, "\u2013")
    .replace(/&hellip;/gi, "\u2026")
    .replace(/&rarr;/gi, "->")
    .replace(/&harr;/gi, "<->")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function cleanEmailBodyText(rawText: string): string {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inForwardHeaders = false;
  let seenForward = false;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (raw === "-- " || trimmed === "--") break;
    if (SIGNATURE_LINE_RE.test(trimmed)) continue;
    if (FORWARD_BANNER_RE.test(trimmed)) {
      inForwardHeaders = true;
      seenForward = true;
      continue;
    }
    if (inForwardHeaders) {
      const stripped = trimmed.replace(/^>+\s?/, "").trim();
      if (!stripped) {
        inForwardHeaders = false;
        continue;
      }
      if (FORWARD_META_RE.test(stripped)) continue;
      inForwardHeaders = false;
    }
    if (REPLY_DIVIDER_RE.test(trimmed) && out.some((l) => l.trim().length > 0)) break;
    if (trimmed.startsWith(">")) {
      if (!seenForward && out.some((l) => l.trim().length > 0)) continue;
      const unquoted = trimmed.replace(/^>+\s?/, "").trim();
      if (unquoted && !SIGNATURE_LINE_RE.test(unquoted) && !FORWARD_META_RE.test(unquoted)) {
        out.push(unquoted);
      }
      continue;
    }
    out.push(raw.trimEnd());
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function parseEmailSubject(rawSubject: string): { cleanedSubject: string; tags: string[] } {
  let s = rawSubject.replace(/[\r\n\t]+/g, " ").trim();
  while (/^(?:re|fwd?|aw):\s*/i.test(s)) s = s.replace(/^(?:re|fwd?|aw):\s*/i, "").trim();
  const tags: string[] = [];
  const cleaned = s
    .replace(/(^|\s)#([A-Za-z][A-Za-z0-9_-]{0,31})\b/g, (_m, lead: string, name: string) => {
      const tag = `#${name.toLowerCase()}`;
      if (!tags.includes(tag)) tags.push(tag);
      return lead;
    })
    .replace(/\s+/g, " ")
    .trim();
  return { cleanedSubject: cleaned, tags };
}

function toBytes(content: ArrayBuffer | Uint8Array | string): Uint8Array {
  if (content instanceof Uint8Array) return content;
  if (content instanceof ArrayBuffer) return new Uint8Array(content);
  return new TextEncoder().encode(content);
}

function combineTags(plusTag: string | null, subjectTags: readonly string[], fallback: string): string {
  const tags: string[] = [];
  for (const raw of [plusTag, ...subjectTags]) {
    if (!raw) continue;
    const clean = raw.trim().toLowerCase().replace(/^#+/, "").replace(/[^a-z0-9_-]+/g, "");
    if (clean && /^[a-z]/.test(clean) && tags.length < 3) {
      const t = `#${clean.slice(0, 32)}`;
      if (!tags.includes(t)) tags.push(t);
    }
  }
  return tags.length > 0 ? tags.join(" ") : fallback;
}

async function readStreamBounded(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | null> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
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
 * Core Email-to-.leaf ingestion adapter.
 * Parses inbound RFC 5322 email via `postal-mime`, extracts text / PNG / audio, then delegates
 * directly to Capture's single `routeAndCompileCapture()` pipeline and Vault's `leaf:propose` push.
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
    return { ok: false, status: "rejected", rejectReason: "Unknown Interleaf ingest address." };
  }
  const rawBytes = typeof rawEmail === "string" ? new TextEncoder().encode(rawEmail) : rawEmail;
  if (rawBytes.byteLength === 0) return { ok: false, status: "skipped", detail: "Empty email." };
  if (rawBytes.byteLength > MAX_INBOUND_EMAIL_BYTES) {
    return { ok: false, status: "rejected", rejectReason: "Email exceeds the 15 MB limit." };
  }
  if (!env.VAULT) {
    return { ok: false, status: "error", detail: "Vault service binding is not configured." };
  }

  // 1. Resolve and authenticate the capability token against UserLeafDO
  const resolveRes = await env.VAULT.fetch(
    new Request(`${SERVICE_VAULT_ORIGIN}/v1/ingest/email/resolve`, {
      method: "GET",
      headers: { "x-interleaf-ingest-token": parsedAddr.token.raw, accept: "application/json" },
    }),
  );
  if (!resolveRes.ok) {
    const err = (await resolveRes.json().catch(() => null)) as { error?: string } | null;
    return {
      ok: false,
      status: resolveRes.status === 401 ? "rejected" : "error",
      rejectReason: err?.error ?? "Invalid or revoked Interleaf ingest address.",
    };
  }
  const resolved = (await resolveRes.json()) as { userId?: string; actor?: string };
  const rawActor = typeof resolved.actor === "string" ? resolved.actor.trim() : "";
  const actor =
    /^human:[A-Za-z0-9._-]+$/.test(rawActor) || /^human:"(?:[^"\\]|\\.)+"$/.test(rawActor)
      ? rawActor
      : "human:reader";

  if (!(await enforceRateLimit(env.AI_LIMITER, `email:${resolved.userId || actor}`))) {
    return { ok: false, status: "rate_limited", actor, detail: "Rate limit reached." };
  }

  // 2. Parse MIME email with `postal-mime` (RFC 5322 / 2047 / 6532 / 2231)
  const email = await PostalMime.parse(rawBytes);
  const { cleanedSubject, tags: subjectTags } = parseEmailSubject(email.subject ?? "");
  const title = cleanedSubject || "Emailed Study Notes";
  const fromAddr = email.from?.address ?? options.envelopeFrom ?? "";
  const fromRemarkable = /remarkable\.com/i.test(fromAddr);
  const chapterHint =
    (cleanedSubject && engine.parseRef(cleanedSubject)?.canonical) ||
    scanCanonicalRefs(cleanedSubject, engine)[0] ||
    null;

  const rawBody = email.text?.trim() || (email.html ? htmlToPlainText(email.html) : "");
  const cleanedBody = cleanEmailBodyText(rawBody);

  const lines: string[] = [];
  const extras: Array<{ page?: number; paragraph?: number }> = [];
  const ocrPages: VisionOcrPageInput[] = [];
  let sourceKind: SourceModality = fromRemarkable ? "remarkable_text" : "text";
  let hadPdfOnly = false;
  let usedOcr = false;
  let usedWhisper = false;

  // 3. Extract supported attachments: Text, PNG/JPEG/WebP (skipping tiny inline signature icons), Audio
  for (const att of email.attachments) {
    const mime = (att.mimeType || "").toLowerCase();
    const name = (att.filename || "").toLowerCase();
    const bytes = toBytes(att.content);
    if (bytes.byteLength === 0) continue;

    if (mime === "application/pdf" || name.endsWith(".pdf")) {
      hadPdfOnly = true;
      continue;
    }
    if (mime === "text/plain" || mime === "text/markdown" || /\.(?:txt|md|markdown)$/.test(name)) {
      const txt = cleanEmailBodyText(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
      for (const seg of splitRawSegmentsWithParagraphs(txt, "lines")) {
        lines.push(seg.text);
        extras.push({ paragraph: seg.paragraph });
      }
      continue;
    }
    if ((mime.startsWith("image/") && mime !== "image/svg+xml") || /\.(?:png|jpe?g|webp)$/.test(name)) {
      const isInline = att.disposition === "inline" || Boolean(att.related) || (att.disposition !== "attachment" && Boolean(att.contentId));
      if (isInline && cleanedBody && (mime === "image/gif" || bytes.byteLength < 4096)) continue;
      if (ocrPages.length < MAX_EMAIL_OCR_PAGES) {
        const safeMime = mime === "image/png" || mime === "image/webp" ? mime : "image/jpeg";
        ocrPages.push({ page: ocrPages.length + 1, dataUrl: `data:${safeMime};base64,${bytesToBase64(bytes)}` });
      }
      continue;
    }
    if ((mime.startsWith("audio/") || /\.(?:m4a|mp3|wav|ogg|webm)$/.test(name)) && bytes.byteLength <= MAX_EMAIL_AUDIO_BYTES && env.AI) {
      try {
        const transcript = await runWhisperTranscribe(env.AI, bytes, chapterHint);
        if (transcript) {
          sourceKind = "voice";
          usedWhisper = true;
          for (const seg of splitRawSegmentsWithParagraphs(transcript, "voice")) {
            lines.push(seg.text);
            extras.push({ paragraph: seg.paragraph });
          }
        }
      } catch {
        // continue with remaining parts
      }
    }
  }

  if (ocrPages.length > 0) {
    if (!env.AI) return { ok: false, status: "error", actor, detail: "Workers AI binding is not configured for OCR." };
    if (!(await enforceRateLimit(env.OCR_LIMITER, `email-ocr:${resolved.userId || actor}`))) {
      return { ok: false, status: "rate_limited", actor, detail: "OCR rate limit reached." };
    }
    const ocr = await runVisionHandwritingOcr(env.AI, ocrPages);
    if (ocr.lines.length > 0) {
      usedOcr = true;
      for (let i = 0; i < ocr.lines.length; i++) {
        lines.push(ocr.lines[i]!);
        extras.push({ page: ocr.linePages[i] });
      }
    }
  }

  if (cleanedBody) {
    const bodySegs = splitRawSegmentsWithParagraphs(cleanedBody, "lines");
    if (lines.length === 0) {
      for (const s of bodySegs) {
        lines.push(s.text);
        extras.push({ paragraph: s.paragraph });
      }
    } else if (bodySegs.length <= 12) {
      lines.unshift(...bodySegs.map((s) => s.text));
      extras.unshift(...bodySegs.map((s) => ({ paragraph: s.paragraph })));
    }
  }

  if (lines.length === 0) {
    return hadPdfOnly
      ? { ok: false, status: "unsupported", actor, sourceKind, detail: "PDF attachments are not yet supported — resend as PNG or Text." }
      : { ok: false, status: "skipped", actor, sourceKind, detail: "No readable text or supported attachments found." };
  }

  // Enforce Capture span & char bounds
  const boundedLines: string[] = [];
  const boundedExtras: Array<{ page?: number; paragraph?: number }> = [];
  let charTotal = 0;
  for (let i = 0; i < lines.length && boundedLines.length < MAX_SPANS_PER_REQUEST; i++) {
    const ln = lines[i]!;
    if (charTotal + ln.length > MAX_TOTAL_CHARS) break;
    boundedLines.push(ln);
    boundedExtras.push(extras[i] ?? {});
    charTotal += ln.length + 1;
  }

  // 4. Run the EXACT shared Capture conversion pipeline (BSB grounding -> Zero-Prose Router -> SHA-256 Proof Compiler)
  const parsedDateMs = email.date ? Date.parse(email.date) : NaN;
  const dateIso =
    Number.isFinite(parsedDateMs) && new Date(parsedDateMs).getUTCFullYear() >= 1990
      ? new Date(parsedDateMs).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  const fallbackTag = fromRemarkable ? "#remarkable" : sourceKind === "voice" ? "#voice" : "#email";
  const tag = combineTags(parsedAddr.tag, subjectTags, fallbackTag);
  const fallbackAiActor = usedOcr ? "ai:cf-gemma-4-26b" : usedWhisper ? "ai:cf-whisper-large-v3-turbo" : "tool:email";

  const result = await routeAndCompileCapture(
    {
      lines: boundedLines,
      extras: boundedExtras,
      sourceKind,
      chapterHint,
      precision: "verse",
      humanActor: actor,
      tag,
      title,
      dateIso,
      fallbackAiActor,
    },
    env,
    engine,
  );

  const fragment = result.pending.leafFragment.trim();
  if (!fragment) {
    return { ok: false, status: "skipped", actor, sourceKind, detail: "No Scripture notes detected.", proofPassed: result.pending.proof.passed };
  }
  if (!result.pending.proof.passed) {
    return { ok: false, status: "error", actor, sourceKind, detail: "0-byte mutation proof failed.", proofPassed: false };
  }

  // 5. Push strictly `proposed` fragment to Vault via shared `applyLeafFragmentPatch` (`Idempotency-Key` dedup)
  const msgId = email.messageId?.trim();
  const dedupSeed = msgId ? `msg:${msgId}` : `raw:${await sha256Hex(new TextDecoder("latin1").decode(rawBytes))}`;
  const idempotencyKey = `email:${(await sha256Hex(dedupSeed)).slice(0, 32)}`;

  const pushRes = await env.VAULT.fetch(
    new Request(`${SERVICE_VAULT_ORIGIN}/v1/ingest/email/push`, {
      method: "POST",
      headers: {
        "x-interleaf-ingest-token": parsedAddr.token.raw,
        "content-type": "text/plain; charset=utf-8",
        "idempotency-key": idempotencyKey,
      },
      body: result.pending.leafFragment,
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
    return { ok: false, status: "error", actor, sourceKind, detail: pushJson?.error ?? `Vault push failed (${pushRes.status}).` };
  }

  const isDup = Boolean(pushJson.duplicate);
  return {
    ok: true,
    status: isDup ? "duplicate" : "ingested",
    actor,
    sourceKind,
    added: pushJson.added ?? 0,
    rev: pushJson.rev,
    duplicate: isDup,
    leafFragment: result.pending.leafFragment,
    proofPassed: true,
  };
}

/** Cloudflare Email Routing entrypoint (`export default { fetch, email }`). */
export async function handleCaptureEmail(
  message: InboundEmailMessageLike,
  env: CaptureEnv,
  engine: InterleafEngine,
): Promise<EmailIngestResult> {
  if ((typeof message.rawSize === "number" && message.rawSize > MAX_INBOUND_EMAIL_BYTES) || !parseEmailIngestAddress(message.to)) {
    const reason = !parseEmailIngestAddress(message.to)
      ? "Unknown Interleaf ingest address."
      : "Email exceeds the 15 MB limit.";
    message.setReject(reason);
    return { ok: false, status: "rejected", rejectReason: reason };
  }
  const rawBytes = await readStreamBounded(message.raw, MAX_INBOUND_EMAIL_BYTES);
  if (!rawBytes) {
    message.setReject("Email exceeds the 15 MB limit.");
    return { ok: false, status: "rejected", rejectReason: "Email exceeds the 15 MB limit." };
  }
  const result = await ingestRawEmail(rawBytes, message.to, env, engine, { envelopeFrom: message.from });
  if (result.status === "rejected") {
    message.setReject(result.rejectReason ?? "Invalid or revoked Interleaf ingest address.");
  }
  return result;
}
