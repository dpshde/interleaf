import PostalMime from "postal-mime";
import type { InterleafEngine, LeafSourceFile } from "../../packages/interleaf/index.js";
import { parseEmailIngestAddress } from "../../worker/auth/clients.js";
import { parseRemarkableRmdoc } from "../src/core/remarkable.js";
import { parseSupernoteBinary } from "../src/core/supernote.js";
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

interface ToMarkdownResultLike {
  readonly format?: string;
  readonly data?: string;
  readonly error?: string;
}

interface AiWithToMarkdown {
  toMarkdown?: (
    files:
      | { name: string; blob: Blob }
      | ReadonlyArray<{ name: string; blob: Blob }>,
  ) => Promise<ToMarkdownResultLike | ReadonlyArray<ToMarkdownResultLike>>;
}

function cleanConvertedMarkdownText(md: string): string {
  return md
    .replace(/\r\n/g, "\n")
    .replace(/```[a-z0-9_-]*\n?/gi, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*_]{3,}\s*$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function extractDocumentTextViaToMarkdown(
  ai: Ai | undefined,
  filename: string,
  bytes: Uint8Array,
  mimeType: string,
): Promise<{ text: string; available: boolean }> {
  const fn = (ai as unknown as AiWithToMarkdown | undefined)?.toMarkdown;
  if (typeof fn !== "function") return { text: "", available: false };
  try {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const raw = await fn.call(ai, {
      name: filename,
      blob: new Blob([copy], { type: mimeType }),
    });
    const first = Array.isArray(raw) ? raw[0] : raw;
    if (!first || first.format === "error" || typeof first.data !== "string") {
      return { text: "", available: true };
    }
    return { text: cleanConvertedMarkdownText(first.data), available: true };
  } catch {
    return { text: "", available: true };
  }
}

function collectExplicitTags(plusTag: string | null, subjectTags: readonly string[]): string[] {
  const tags: string[] = [];
  for (const raw of [plusTag, ...subjectTags]) {
    if (!raw) continue;
    const clean = raw.trim().toLowerCase().replace(/^#+/, "").replace(/[^a-z0-9_-]+/g, "");
    if (clean && /^[a-z]/.test(clean) && tags.length < 3) {
      const t = `#${clean.slice(0, 32)}`;
      if (!tags.includes(t)) tags.push(t);
    }
  }
  return tags;
}

function combineTags(plusTag: string | null, subjectTags: readonly string[], fallback: string): string {
  const tags = collectExplicitTags(plusTag, subjectTags);
  return tags.length > 0 ? tags.join(" ") : fallback;
}

async function recordEmailOutcomeEvent(
  env: CaptureEnv,
  token: string,
  ev: {
    status: "skipped" | "unsupported" | "rate_limited" | "error";
    subject: string;
    detail: string;
  },
): Promise<void> {
  if (!env.VAULT) return;
  try {
    await env.VAULT.fetch(
      new Request(`${SERVICE_VAULT_ORIGIN}/v1/ingest/email/event`, {
        method: "POST",
        headers: {
          "x-interleaf-ingest-token": token,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(ev),
      }),
    );
  } catch {
    // best-effort activity logging; never break email processing
  }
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
    const detail = "Rate limit reached.";
    await recordEmailOutcomeEvent(env, parsedAddr.token.raw, {
      status: "rate_limited",
      subject: "Rate limited",
      detail,
    });
    return { ok: false, status: "rate_limited", actor, detail };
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
  const directLeafFiles: LeafSourceFile[] = [];
  let sourceKind: SourceModality = fromRemarkable ? "remarkable_text" : "text";
  let unsupportedDetail: string | null = null;
  let usedOcr = false;
  let usedWhisper = false;

  // 3. Extract supported attachments:
  //    - Direct `.leaf` & stamped PNG/PDF containers (lossless $0 via single-source Rust WASM)
  //    - Text PDF / `.docx` (free Workers AI `toMarkdown`, with honest scan-only PDF reporting)
  //    - reMarkable `.rmdoc` & Supernote `.note`/`.mark` text layers ($0 pure-TS parsers)
  //    - Plain text/Markdown, handwritten PNG/JPEG/WebP (Vision OCR), and Audio (Whisper)
  for (const att of email.attachments) {
    const mime = (att.mimeType || "").toLowerCase();
    const name = (att.filename || "").toLowerCase();
    const bytes = toBytes(att.content);
    if (bytes.byteLength === 0) continue;

    if (name.endsWith(".leaf") || mime === "text/x-interleaf") {
      const leafText = new TextDecoder("utf-8", { fatal: false }).decode(bytes).trim();
      if (leafText) {
        const parsedLeaf = engine.parse(leafText);
        const hasErrors = parsedLeaf.diagnostics.some((d) => d.severity === "error");
        const hasContent =
          parsedLeaf.artifacts.length > 0 || parsedLeaf.chains.length > 0 || parsedLeaf.rules.length > 0;
        if (!hasErrors && hasContent) {
          directLeafFiles.push({ name: att.filename || "attached.leaf", source: leafText });
          continue;
        }
        // Fallback: treat malformed `.leaf` attachment as plain text notes
        const txt = cleanEmailBodyText(leafText);
        for (const seg of splitRawSegmentsWithParagraphs(txt, "lines")) {
          lines.push(seg.text);
          extras.push({ paragraph: seg.paragraph });
        }
      }
      continue;
    }

    if (mime === "application/pdf" || name.endsWith(".pdf")) {
      const embedded = engine.extractLeafContainer(bytes);
      if (embedded.ok && embedded.leaf) {
        directLeafFiles.push({
          name: embedded.filename || att.filename || "stamped.leaf",
          source: embedded.leaf,
        });
        continue;
      }
      const md = await extractDocumentTextViaToMarkdown(
        env.AI,
        att.filename || "notes.pdf",
        bytes,
        "application/pdf",
      );
      if (md.text.length >= 8) {
        for (const seg of splitRawSegmentsWithParagraphs(md.text, "lines")) {
          lines.push(seg.text);
          extras.push({ paragraph: seg.paragraph });
        }
      } else {
        unsupportedDetail = md.available
          ? "Scanned PDF has no text layer — resend as PNG or Text."
          : "PDF attachments are not yet supported — resend as PNG or Text.";
      }
      continue;
    }

    if (
      mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
      name.endsWith(".docx")
    ) {
      const md = await extractDocumentTextViaToMarkdown(
        env.AI,
        att.filename || "notes.docx",
        bytes,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      );
      if (md.text.length >= 4) {
        for (const seg of splitRawSegmentsWithParagraphs(md.text, "lines")) {
          lines.push(seg.text);
          extras.push({ paragraph: seg.paragraph });
        }
      } else {
        unsupportedDetail = "Could not extract text from .docx attachment — resend as Text or PNG.";
      }
      continue;
    }

    if (name.endsWith(".rmdoc")) {
      try {
        const rm = await parseRemarkableRmdoc(bytes, att.filename || "notebook.rmdoc");
        if (rm.lines.length > 0) {
          sourceKind = "remarkable_text";
          for (const ln of rm.lines) {
            lines.push(ln);
            extras.push({});
          }
        } else if (rm.hasRawStrokePages) {
          unsupportedDetail = "reMarkable .rmdoc has raw strokes only — convert to text or send as PNG.";
        }
      } catch {
        unsupportedDetail = "Could not read .rmdoc archive — resend as PNG or Text.";
      }
      continue;
    }

    if (name.endsWith(".note") || name.endsWith(".mark")) {
      try {
        const sn = parseSupernoteBinary(bytes, { decodeBitmaps: false });
        if (sn.hasRecognitionText && sn.textElements.length > 0) {
          sourceKind = "supernote_rtr";
          for (const item of sn.textElements) {
            for (const seg of splitRawSegmentsWithParagraphs(item.text, "lines")) {
              lines.push(seg.text);
              extras.push({ page: item.page, paragraph: seg.paragraph });
            }
          }
        } else {
          unsupportedDetail = "Supernote file has no Real-Time Recognition text — enable RTR or send as PNG.";
        }
      } catch {
        unsupportedDetail = "Could not read Supernote attachment — resend as PNG or Text.";
      }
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
      if (mime === "image/png" || name.endsWith(".png")) {
        const embedded = engine.extractLeafContainer(bytes);
        if (embedded.ok && embedded.leaf) {
          directLeafFiles.push({
            name: embedded.filename || att.filename || "stamped.leaf",
            source: embedded.leaf,
          });
          continue;
        }
      }
      const isInline = att.disposition === "inline" || Boolean(att.related) || (att.disposition !== "attachment" && Boolean(att.contentId));
      if (isInline && (cleanedBody || directLeafFiles.length > 0) && (mime === "image/gif" || bytes.byteLength < 4096)) continue;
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
    if (!env.AI) {
      const detail = "Workers AI binding is not configured for OCR.";
      await recordEmailOutcomeEvent(env, parsedAddr.token.raw, { status: "error", subject: title, detail });
      return { ok: false, status: "error", actor, detail };
    }
    if (!(await enforceRateLimit(env.OCR_LIMITER, `email-ocr:${resolved.userId || actor}`))) {
      const detail = "OCR rate limit reached.";
      await recordEmailOutcomeEvent(env, parsedAddr.token.raw, { status: "rate_limited", subject: title, detail });
      return { ok: false, status: "rate_limited", actor, detail };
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

  if (lines.length === 0 && directLeafFiles.length === 0) {
    if (unsupportedDetail) {
      await recordEmailOutcomeEvent(env, parsedAddr.token.raw, {
        status: "unsupported",
        subject: title,
        detail: unsupportedDetail,
      });
      return { ok: false, status: "unsupported", actor, sourceKind, detail: unsupportedDetail };
    }
    const detail = "No readable text or supported attachments found.";
    await recordEmailOutcomeEvent(env, parsedAddr.token.raw, { status: "skipped", subject: title, detail });
    return { ok: false, status: "skipped", actor, sourceKind, detail };
  }

  const parsedDateMs = email.date ? Date.parse(email.date) : NaN;
  const dateIso =
    Number.isFinite(parsedDateMs) && new Date(parsedDateMs).getUTCFullYear() >= 1990
      ? new Date(parsedDateMs).toISOString().slice(0, 10)
      : new Date().toISOString().slice(0, 10);
  const explicitTags = collectExplicitTags(parsedAddr.tag, subjectTags);
  const fallbackTag = fromRemarkable ? "#remarkable" : sourceKind === "voice" ? "#voice" : "#email";
  const tag = combineTags(parsedAddr.tag, subjectTags, fallbackTag);
  const fallbackAiActor = usedOcr ? "ai:cf-gemma-4-26b" : usedWhisper ? "ai:cf-whisper-large-v3-turbo" : "tool:email";

  let routedFragment = "";
  let proofPassed = true;
  if (lines.length > 0) {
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
    proofPassed = result.pending.proof.passed;
    if (!proofPassed) {
      const detail = "0-byte mutation proof failed.";
      await recordEmailOutcomeEvent(env, parsedAddr.token.raw, { status: "error", subject: title, detail });
      return { ok: false, status: "error", actor, sourceKind, detail, proofPassed: false };
    }
    routedFragment = result.pending.leafFragment.trim();
  }

  let finalFragment = routedFragment;
  if (directLeafFiles.length > 0) {
    const combineInputs: LeafSourceFile[] = [...directLeafFiles];
    if (routedFragment) {
      combineInputs.push({ name: "email-body.leaf", source: routedFragment });
    }
    const combined = engine.combine(combineInputs, {
      by: actor,
      via: "tool:email",
      extraTags: explicitTags,
      dedupe: true,
      order: "canonical",
    });
    finalFragment = combined.source.trim();
  }

  if (!finalFragment) {
    const detail = "No Scripture notes detected.";
    await recordEmailOutcomeEvent(env, parsedAddr.token.raw, { status: "skipped", subject: title, detail });
    return { ok: false, status: "skipped", actor, sourceKind, detail, proofPassed };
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
        "x-interleaf-email-subject": encodeURIComponent(title.slice(0, 80)),
      },
      body: finalFragment,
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
    leafFragment: finalFragment,
    proofPassed,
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
  if (result.status === "rejected" || result.status === "unsupported") {
    message.setReject(
      result.rejectReason ?? result.detail ?? "Invalid or unsupported Interleaf email.",
    );
  }
  return result;
}
