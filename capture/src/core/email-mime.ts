/**
 * Zero-dependency RFC 5322 + MIME parser for Interleaf Email-to-.leaf Capture.
 *
 * Works identically inside Cloudflare Email Workers, Bun tests, and browsers (`.eml` drag-drop):
 *   - Header unfolding + RFC 2047 encoded-word decoding (`=?UTF-8?B?...?=`, `=?UTF-8?Q?...?=`)
 *   - Recursive `multipart/*` boundary splitting (`mixed`, `alternative`, `related`, `digest`)
 *   - `base64` and `quoted-printable` transfer decoding (UTF-8 safe)
 *   - Clean `text/html` -> line-preserving plain text fallback
 *   - Boilerplate & device signature stripping (`Sent from my reMarkable`, `Sent from my iPhone`, etc.)
 *   - Attachment classification (images, Supernote `.note`/`.mark`, reMarkable `.rmdoc`, text, audio, PDF)
 *   - Embedded-JPEG inspection for scanned/raster PDFs vs. vector-only PDFs
 */

export type EmailAttachmentKind =
  | "image"
  | "supernote"
  | "remarkable_rmdoc"
  | "text"
  | "audio"
  | "pdf"
  | "other";

export interface EmailAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly kind: EmailAttachmentKind;
  readonly inline: boolean;
  readonly bytes: Uint8Array;
}

export interface ParsedMimeEmail {
  readonly subject: string;
  readonly cleanedSubject: string;
  readonly subjectTags: readonly string[];
  readonly from: string;
  readonly to: string;
  readonly messageId: string | null;
  readonly dateIso: string | null;
  readonly textBody: string;
  readonly htmlBody: string;
  readonly cleanedBody: string;
  readonly attachments: readonly EmailAttachment[];
}

const MAX_MIME_DEPTH = 8;
const MAX_PDF_JPEGS = 8;

function latin1BytesToString(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let out = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    out += String.fromCharCode(...slice);
  }
  return out;
}

function decodeCharsetBytes(bytes: Uint8Array, charsetRaw?: string): string {
  const charset = (charsetRaw ?? "utf-8").trim().toLowerCase().replace(/^["']|["']$/g, "");
  try {
    return new TextDecoder(charset || "utf-8", { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

function decodeBase64ToBytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/[^A-Za-z0-9+/=]/g, "");
  if (!cleaned) return new Uint8Array(0);
  const padLen = cleaned.length % 4 === 0 ? 0 : 4 - (cleaned.length % 4);
  const padded = padLen > 0 ? cleaned + "=".repeat(padLen) : cleaned;
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

function decodeQuotedPrintableToBytes(raw: string, headerMode = false): Uint8Array {
  const unfolded = headerMode ? raw : raw.replace(/=\r?\n/g, "");
  const out: number[] = [];
  for (let i = 0; i < unfolded.length; i++) {
    const ch = unfolded[i]!;
    if (headerMode && ch === "_") {
      out.push(0x20);
      continue;
    }
    if (ch === "=" && i + 2 < unfolded.length) {
      const hex = unfolded.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(unfolded.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

/** Decode RFC 2047 encoded words (`=?UTF-8?B?...?=` and `=?UTF-8?Q?...?=`). */
export function decodeRfc2047(value: string): string {
  // Collapse whitespace strictly between adjacent encoded-words per RFC 2047 §6.2
  const collapsed = value.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(
    /=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g,
    (_m, charset: string, enc: string, payload: string) => {
      const bytes =
        enc.toUpperCase() === "B"
          ? decodeBase64ToBytes(payload)
          : decodeQuotedPrintableToBytes(payload, true);
      return decodeCharsetBytes(bytes, charset);
    },
  );
}

function latin1StringToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
  return out;
}

function decodeHeaderUtf8(rawLatin1: string): string {
  // Decode RFC 6532 raw UTF-8 header bytes before applying RFC 2047 encoded-word decoding
  const decoded = new TextDecoder("utf-8", { fatal: false }).decode(latin1StringToBytes(rawLatin1));
  return decodeRfc2047(decoded);
}

function parseHeaderBlock(rawHeaderStr: string): Map<string, string[]> {
  const headers = new Map<string, string[]>();
  const unfolded = rawHeaderStr.replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (!name) continue;
    let list = headers.get(name);
    if (!list) {
      list = [];
      headers.set(name, list);
    }
    list.push(val);
  }
  return headers;
}

function firstHeader(headers: Map<string, string[]>, key: string): string {
  return headers.get(key.toLowerCase())?.[0] ?? "";
}

function parseContentType(raw: string): { mime: string; params: Record<string, string> } {
  const params: Record<string, string> = {};
  if (!raw) return { mime: "text/plain", params };
  const parts = raw.split(";");
  const mime = (parts[0] ?? "text/plain").trim().toLowerCase() || "text/plain";
  for (let i = 1; i < parts.length; i++) {
    const seg = parts[i]!.trim();
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    const k = seg.slice(0, eq).trim().toLowerCase();
    let v = seg.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    params[k] = v;
  }
  return { mime, params };
}

function extractFilename(
  ctParams: Record<string, string>,
  cdParams: Record<string, string>,
): string {
  const rawStar = cdParams["filename*"] ?? ctParams["name*"];
  if (rawStar) {
    const idx = rawStar.lastIndexOf("''");
    const encoded = idx >= 0 ? rawStar.slice(idx + 2) : rawStar;
    try {
      return decodeURIComponent(encoded).trim();
    } catch {
      return encoded.trim();
    }
  }
  const rawName = cdParams.filename ?? ctParams.name ?? "";
  return rawName ? decodeRfc2047(rawName).trim() : "";
}

function classifyAttachment(filename: string, mime: string): EmailAttachmentKind {
  const lower = filename.toLowerCase();
  const ct = mime.toLowerCase();
  if (/\.(?:note|mark)$/.test(lower)) return "supernote";
  if (/\.rmdoc$/.test(lower)) return "remarkable_rmdoc";
  if (ct === "application/pdf" || /\.pdf$/.test(lower)) return "pdf";
  if (
    (ct.startsWith("image/") && ct !== "image/svg+xml") ||
    /\.(?:png|jpe?g|webp|gif|bmp)$/.test(lower)
  ) {
    return "image";
  }
  if (ct.startsWith("audio/") || /\.(?:m4a|mp3|wav|ogg|webm|aac|flac)$/.test(lower)) {
    return "audio";
  }
  if (ct === "text/plain" || ct === "text/markdown" || /\.(?:txt|md|markdown)$/.test(lower)) {
    return "text";
  }
  return "other";
}

function splitHeaderAndBody(rawStr: string): { headerStr: string; bodyStr: string } {
  const crlfIdx = rawStr.indexOf("\r\n\r\n");
  const lfIdx = rawStr.indexOf("\n\n");
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
    return { headerStr: rawStr.slice(0, crlfIdx), bodyStr: rawStr.slice(crlfIdx + 4) };
  }
  if (lfIdx !== -1) {
    return { headerStr: rawStr.slice(0, lfIdx), bodyStr: rawStr.slice(lfIdx + 2) };
  }
  return { headerStr: "", bodyStr: rawStr };
}

function splitMultipart(bodyStr: string, boundary: string): string[] {
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?:^|\\r?\\n)--${escaped}(?:--)?[ \\t]*(?:\\r?\\n|$)`, "g");
  const matches: Array<{ start: number; end: number; closing: boolean }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(bodyStr)) !== null) {
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      closing: m[0].includes(`--${boundary}--`),
    });
    if (matches[matches.length - 1]!.closing) break;
  }
  const parts: string[] = [];
  for (let i = 0; i + 1 < matches.length; i++) {
    const part = bodyStr.slice(matches[i]!.end, matches[i + 1]!.start);
    if (part.trim().length > 0) parts.push(part);
  }
  return parts;
}

function decodePartBody(bodyStr: string, transferEncoding: string): Uint8Array {
  const enc = transferEncoding.trim().toLowerCase();
  if (enc === "base64") return decodeBase64ToBytes(bodyStr);
  if (enc === "quoted-printable") return decodeQuotedPrintableToBytes(bodyStr, false);
  const out = new Uint8Array(bodyStr.length);
  for (let i = 0; i < bodyStr.length; i++) out[i] = bodyStr.charCodeAt(i) & 0xff;
  return out;
}

function decodeHtmlEntities(text: string): string {
  return text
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
    .replace(/&bull;/gi, "\u2022")
    .replace(/&rarr;/gi, "->")
    .replace(/&larr;/gi, "<-")
    .replace(/&harr;/gi, "<->")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : "";
    });
}

/** Convert an HTML email part into clean, line-preserving plain text. */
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
  return decodeHtmlEntities(stripped)
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const SIGNATURE_LINE_RE =
  /^(?:sent from my (?:remarkable|iphone|ipad|android|supernote|kindle|mobile|pixel|galaxy)|sent via remarkable|get outlook for |sent from mail for windows|this email was sent from a remarkable)/i;

const FORWARD_BANNER_RE =
  /^(?:-{2,}\s*forwarded message\s*-{2,}|begin forwarded message:)\s*$/i;

const FORWARD_META_HEADER_RE = /^(?:from|to|cc|date|sent|subject):\s+.+$/i;

const REPLY_HEADER_RE = /^on\s+.{6,120}\s+wrote:\s*$/i;
const OUTLOOK_REPLY_DIVIDER_RE = /^(?:_{10,}|-{4,}\s*original message\s*-{4,})\s*$/i;

/**
 * Strip device footers, signature blocks (`-- `), forwarded-header metadata banners, and
 * quoted reply tails while preserving verbatim study notes (including forwarded note prose).
 */
export function cleanEmailBodyText(rawText: string): string {
  const lines = rawText.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inForwardHeaders = false;
  let seenForwardBanner = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const trimmed = raw.trim();

    // Standard RFC 3676 signature delimiter (`-- `) always terminates the body
    if (raw === "-- " || trimmed === "--") {
      break;
    }

    if (SIGNATURE_LINE_RE.test(trimmed)) {
      continue;
    }

    if (FORWARD_BANNER_RE.test(trimmed)) {
      inForwardHeaders = true;
      seenForwardBanner = true;
      continue;
    }

    if (inForwardHeaders) {
      const strippedLead = trimmed.replace(/^>+\s?/, "").trim();
      if (!strippedLead) {
        inForwardHeaders = false;
        continue;
      }
      if (FORWARD_META_HEADER_RE.test(strippedLead)) {
        continue;
      }
      inForwardHeaders = false;
    }

    // Stop before trailing reply threads (`On Mon, Dec 21 ... wrote:` or Outlook `________` dividers)
    if (
      (REPLY_HEADER_RE.test(trimmed) || OUTLOOK_REPLY_DIVIDER_RE.test(trimmed)) &&
      out.some((l) => l.trim().length > 0)
    ) {
      break;
    }

    // Preserve forwarded `> ` lines (e.g. Apple Mail forwards) while dropping quoted reply tails
    if (trimmed.startsWith(">")) {
      if (!seenForwardBanner && out.some((l) => l.trim().length > 0)) continue;
      const unquoted = trimmed.replace(/^>+\s?/, "").trim();
      if (unquoted && !SIGNATURE_LINE_RE.test(unquoted) && !FORWARD_META_HEADER_RE.test(unquoted)) {
        out.push(unquoted);
      }
      continue;
    }

    out.push(raw.trimEnd());
  }

  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Strip `Fwd:` / `Re:` prefixes and extract `#tags` from an email subject line. */
export function parseEmailSubject(rawSubject: string): {
  cleanedSubject: string;
  tags: string[];
} {
  let s = decodeRfc2047(rawSubject).replace(/[\r\n\t]+/g, " ").trim();
  // Repeatedly strip leading `Re:`, `Fwd:`, `Fw:` prefixes
  while (/^(?:re|fwd?|aw):\s*/i.test(s)) {
    s = s.replace(/^(?:re|fwd?|aw):\s*/i, "").trim();
  }
  const tags: string[] = [];
  const cleaned = s
    .replace(/(^|\s)#([A-Za-z][A-Za-z0-9_-]{0,31})\b/g, (_m, lead: string, tagName: string) => {
      const normalized = `#${tagName.toLowerCase()}`;
      if (!tags.includes(normalized)) tags.push(normalized);
      return lead;
    })
    .replace(/\s+/g, " ")
    .trim();
  return { cleanedSubject: cleaned, tags };
}

function parseEmailDateIso(rawDate: string): string | null {
  if (!rawDate.trim()) return null;
  const ms = Date.parse(rawDate.trim());
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  if (y < 1990 || y > 2100) return null;
  return d.toISOString().slice(0, 10);
}

/** Parse a raw RFC 5322 email (bytes or string) into clean headers, body, and attachments. */
export function parseMimeEmail(rawInput: Uint8Array | string): ParsedMimeEmail {
  const rawBytes = typeof rawInput === "string" ? new TextEncoder().encode(rawInput) : rawInput;
  const rawStr = latin1BytesToString(rawBytes);
  const { headerStr, bodyStr } = splitHeaderAndBody(rawStr);
  const headers = parseHeaderBlock(headerStr);

  const subject = decodeHeaderUtf8(firstHeader(headers, "subject")).trim();
  const { cleanedSubject, tags: subjectTags } = parseEmailSubject(subject);
  const from = decodeHeaderUtf8(firstHeader(headers, "from")).trim();
  const to = decodeHeaderUtf8(firstHeader(headers, "to")).trim();
  const rawMsgId = firstHeader(headers, "message-id").trim();
  const messageId = rawMsgId ? rawMsgId.replace(/^<|>$/g, "").trim() || null : null;
  const dateIso = parseEmailDateIso(firstHeader(headers, "date"));

  const textParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: EmailAttachment[] = [];

  const walkPart = (partHeaders: Map<string, string[]>, partBody: string, depth: number) => {
    if (depth > MAX_MIME_DEPTH) return;
    const ct = parseContentType(firstHeader(partHeaders, "content-type"));
    const cd = parseContentType(firstHeader(partHeaders, "content-disposition"));
    const transferEnc = firstHeader(partHeaders, "content-transfer-encoding");

    if (ct.mime.startsWith("multipart/")) {
      const boundary = ct.params.boundary;
      if (!boundary) return;
      for (const childRaw of splitMultipart(partBody, boundary)) {
        const { headerStr: ch, bodyStr: cb } = splitHeaderAndBody(childRaw);
        walkPart(parseHeaderBlock(ch), cb, depth + 1);
      }
      return;
    }

    const filename = extractFilename(ct.params, cd.params);
    const isExplicitAttachment = cd.mime === "attachment" || Boolean(filename);
    const decodedBytes = decodePartBody(partBody, transferEnc);

    if (!isExplicitAttachment && ct.mime === "text/plain") {
      const txt = decodeCharsetBytes(decodedBytes, ct.params.charset);
      if (txt.trim()) textParts.push(txt);
      return;
    }

    if (!isExplicitAttachment && ct.mime === "text/html") {
      const html = decodeCharsetBytes(decodedBytes, ct.params.charset);
      if (html.trim()) htmlParts.push(html);
      return;
    }

    // Named attachment or non-text payload (inline photo, Supernote .note, audio, PDF, etc.)
    const kind = classifyAttachment(filename, ct.mime);
    const hasContentId = Boolean(firstHeader(partHeaders, "content-id"));
    const isInline = cd.mime === "inline" || (cd.mime !== "attachment" && hasContentId);
    if (decodedBytes.byteLength > 0) {
      attachments.push({
        filename: filename || `attachment.${ct.mime.split("/")[1] || "bin"}`,
        contentType: ct.mime,
        kind,
        inline: isInline,
        bytes: decodedBytes,
      });
    }
  };

  walkPart(headers, bodyStr, 0);

  const textBody = textParts.join("\n\n").trim();
  const htmlBody = htmlParts.join("\n\n").trim();
  const chosenBody = textBody || (htmlBody ? htmlToPlainText(htmlBody) : "");
  const cleanedBody = cleanEmailBodyText(chosenBody);

  return {
    subject,
    cleanedSubject,
    subjectTags,
    from,
    to,
    messageId,
    dateIso,
    textBody,
    htmlBody,
    cleanedBody,
    attachments,
  };
}

/**
 * Walk JPEG segments starting at `soi` (`FF D8`) so APP1 EXIF thumbnails (`FF D9` inside a
 * length-prefixed APP segment) never prematurely truncate the enclosing image.
 */
function findJpegEnd(buf: Uint8Array, soi: number): number {
  const len = buf.length;
  let i = soi + 2;
  let inEntropyScan = false;

  while (i + 1 < len) {
    if (!inEntropyScan) {
      if (buf[i] !== 0xff) {
        // Fallback to raw EOI scan for synthetic/non-standard streams
        inEntropyScan = true;
        continue;
      }
      while (i + 1 < len && buf[i + 1] === 0xff) i++;
      if (i + 1 >= len) return -1;
      const marker = buf[i + 1]!;
      i += 2;
      if (marker === 0xd9) return i; // EOI
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
      if (i + 2 > len) return -1;
      const segLen = (buf[i]! << 8) | buf[i + 1]!;
      if (segLen < 2 || i + segLen > len) return -1;
      i += segLen;
      if (marker === 0xda) inEntropyScan = true; // Start Of Scan
    } else {
      if (buf[i] === 0xff) {
        const next = buf[i + 1]!;
        if (next === 0xd9) return i + 2;
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
          i += 2;
          continue;
        }
      }
      i++;
    }
  }
  return -1;
}

/**
 * Inspect a PDF attachment with zero external libraries:
 * Extracts embedded JPEG page images (`FF D8 FF ... FF D9`) commonly found in scanned/raster PDFs.
 * Returns `embeddedJpegs: []` for pure vector-stroke PDFs (e.g., reMarkable's default vector PDF).
 */
export function extractEmbeddedPdfJpegs(
  pdfBytes: Uint8Array,
  maxImages = MAX_PDF_JPEGS,
): Uint8Array[] {
  const images: Uint8Array[] = [];
  let pos = 0;
  const len = pdfBytes.length;

  while (pos + 4 < len && images.length < maxImages) {
    if (pdfBytes[pos] === 0xff && pdfBytes[pos + 1] === 0xd8 && pdfBytes[pos + 2] === 0xff) {
      const end = findJpegEnd(pdfBytes, pos);
      if (end > pos) {
        const slice = pdfBytes.subarray(pos, end);
        if (slice.byteLength >= 2048) {
          images.push(slice);
        }
        pos = end;
        continue;
      }
    }
    pos++;
  }

  return images;
}
