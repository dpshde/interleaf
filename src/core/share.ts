/**
 * Zero-server, self-contained read-only share links for Interleaf (`/s#v1.<payload>`).
 *
 * - Slices either the full `.leaf` file or a query-filtered subsection into a clean,
 *   canonical, valid Part I `.leaf` document (never leaking the query expression to recipients).
 * - Compresses the `.leaf` text with native Web Streams `deflate-raw` + base64url directly
 *   inside the URL `#fragment` — zero server storage, zero accounts, zero expiry, and zero
 *   privacy leakage (URL fragments are never sent to the server in HTTP requests).
 */

import {
  BOOK_BY_CODE,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  refInScope,
  type Translation,
} from "./bible";
import { formatDocument } from "./format";
import {
  parseDocument,
  type Artifact,
  type Blame,
  type ChainDef,
  type ParsedDocument,
} from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";
import {
  compareCanonicalRef,
  evaluateQuery,
  evaluateRules,
  liftShorthandToQuery,
} from "./query";

/** Safe ceiling for compressed `#v1.<base64url>` URL fragments across modern browsers & chat apps. */
export const MAX_SHARE_HASH_CHARS = 32_000;
/** Decompression ceiling guarding against crafted deflate-bomb links. */
const MAX_DECOMPRESSED_SHARE_BYTES = 1_000_000;

export type ShareScopeKind = "full" | "chapter" | "book" | "query";

export interface SliceLeafOptions {
  readonly translation?: Translation;
  readonly provider?: StudyProvider;
  readonly titleOverride?: string;
}

export interface SliceLeafResult {
  readonly ok: boolean;
  readonly leafSource: string;
  readonly title: string;
  readonly artifactCount: number;
  readonly chainCount: number;
  readonly ruleCount: number;
  readonly passageCount: number;
  readonly bookCount: number;
  readonly matchedVerseCount: number;
  readonly error: string | null;
}

export interface EncodedShareLink {
  readonly hash: string;
  readonly url: string;
  readonly rawBytes: number;
  readonly hashChars: number;
  readonly tooLarge: boolean;
}

export interface DecodedSharePayload {
  readonly ok: boolean;
  readonly source: string;
  readonly error: string | null;
}

function escapeQuoted(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function formatMetaBracket(
  blame: Blame,
  headerBy: string | null,
  headerDate: string | null,
  extras: readonly string[] = [],
): string {
  const parts: string[] = [...extras];
  const sameBy = headerBy !== null && blame.by === headerBy;
  if (!sameBy && blame.by && !blame.by.startsWith("rule:")) {
    parts.push(`by ${blame.by}`);
  }
  if (blame.verifiedBy) {
    parts.push(
      blame.verifiedDate
        ? `verified ${blame.verifiedBy} ${blame.verifiedDate}`
        : `verified ${blame.verifiedBy}`,
    );
  }
  if (blame.date && blame.date !== headerDate) {
    parts.push(`date ${blame.date}`);
  }
  return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
}

function renderArtifactLine(
  a: Artifact,
  headerBy: string | null,
  headerDate: string | null,
): string {
  switch (a.kind) {
    case "mark": {
      const extras: string[] = [];
      if (a.tr) extras.push(`tr ${a.tr}`);
      const quotePart = a.quote ? ` "${escapeQuoted(a.quote)}"` : "";
      const tagPart = a.tags.length > 0 ? ` ${a.tags.join(" ")}` : "";
      const meta = formatMetaBracket(a.blame, headerBy, headerDate, extras);
      return `  mark ${a.style}${quotePart}${tagPart}${meta}`;
    }
    case "xref": {
      const arrow = a.bidirectional ? "<->" : "->";
      const extras: string[] = [];
      if (a.rel && a.rel !== "see") extras.push(`rel ${a.rel}`);
      const meta = formatMetaBracket(a.blame, headerBy, headerDate, extras);
      return `  xref ${arrow} ${a.to}${meta}`;
    }
    case "note": {
      const tagPart = a.tags.length > 0 ? ` ${a.tags.join(" ")}` : "";
      const meta = formatMetaBracket(a.blame, headerBy, headerDate);
      const isMultiline = a.text.includes("\n") || a.text.length > 140 || a.text.trimStart().startsWith("- ");
      if (!isMultiline) {
        return `  note "${escapeQuoted(a.text)}"${tagPart}${meta}`;
      }
      const bodyLines = a.text.split("\n").map((line) => (line.trim().length === 0 ? "" : `    ${line}`));
      return `  note:${tagPart}${meta}\n${bodyLines.join("\n")}`;
    }
    case "read": {
      const extras: string[] = [];
      if (a.plan) extras.push(`plan "${escapeQuoted(a.plan)}"`);
      if (a.tr) extras.push(`tr ${a.tr}`);
      // Read date is positional; avoid repeating it in trailing [date ...]
      const meta = formatMetaBracket(
        { ...a.blame, date: null },
        headerBy,
        headerDate,
        extras,
      );
      return `  read ${a.date}${meta}`;
    }
  }
}

function renderChainBlock(
  c: ChainDef,
  headerBy: string | null,
  headerDate: string | null,
): string {
  const extras: string[] = [];
  if (c.rel && c.rel !== "see") extras.push(`rel ${c.rel}`);
  const meta = formatMetaBracket(c.blame, headerBy, headerDate, extras);
  return `chain "${escapeQuoted(c.name)}"${meta}\n  ${c.refs.join(" -> ")}`;
}

function emitCleanLeaf(
  doc: ParsedDocument,
  artifacts: readonly Artifact[],
  chains: readonly ChainDef[],
  titleOverride?: string,
): string {
  const headerBy = doc.header.by ?? "human:reader";
  const headerDate = doc.header.date;
  const title = (titleOverride?.trim() || doc.header.title || "Shared Bible Study").trim();

  const lines: string[] = [];
  lines.push(`title "${escapeQuoted(title)}"`);
  lines.push(`v11n ${doc.header.v11n || "eng"}`);
  lines.push(`by ${headerBy}`);
  if (headerDate) {
    lines.push(`date ${headerDate}`);
  }

  const byRef = new Map<string, Artifact[]>();
  for (const a of artifacts) {
    if (a.kind === "xref" && a.id.startsWith("chain:")) continue;
    const key = a.kind === "xref" ? a.from : a.ref;
    const list = byRef.get(key);
    if (list) list.push(a);
    else byRef.set(key, [a]);
  }

  const sortedRefs = [...byRef.keys()].sort(compareCanonicalRef);
  for (const refKey of sortedRefs) {
    lines.push("");
    lines.push(`@${refKey}`);
    const list = byRef.get(refKey)!;
    for (const a of list) {
      lines.push(renderArtifactLine(a, headerBy, headerDate));
    }
  }

  for (const c of chains) {
    lines.push("");
    lines.push(renderChainBlock(c, headerBy, headerDate));
  }

  const raw = `${lines.join("\n")}\n`;
  return formatDocument(raw);
}

function applyTitleOverride(formattedLeaf: string, titleOverride?: string): string {
  const clean = titleOverride?.trim();
  if (!clean) return formattedLeaf;
  const escaped = `title "${escapeQuoted(clean)}"`;
  if (/^title\s+"[^"]*"/m.test(formattedLeaf)) {
    return formattedLeaf.replace(/^title\s+"[^"]*"/m, escaped);
  }
  return `${escaped}\n${formattedLeaf}`;
}

function refsOverlapMatched(
  ref: string,
  target: "verses" | "chapters",
  matchedSet: ReadonlySet<string>,
  matchedScopes: readonly string[],
): boolean {
  if (matchedSet.has(ref)) return true;
  const parsed = parseRef(ref);
  if (target === "verses") {
    // A verse query ("all verses that say X") matches verse/range annotations containing
    // any matched verse — never unrelated book-only (`@ROM`) or chapter-only (`@ROM.8`) blocks.
    if (!parsed?.verseStart) return false;
    for (const v of matchedScopes) {
      if (refInScope(v, ref)) return true;
    }
    const expanded = expandRefToVerses(ref);
    if (expanded.length > 0 && expanded.length <= 200) {
      for (const v of expanded) {
        if (matchedSet.has(v)) return true;
      }
    }
    return false;
  }
  // Chapter query: match chapter-level and verse-level annotations inside any matched chapter
  if (!parsed?.chapter) return false;
  for (const ch of matchedScopes) {
    if (refInScope(ref, ch)) return true;
  }
  return false;
}

function countStats(leafSource: string): {
  title: string;
  artifactCount: number;
  chainCount: number;
  ruleCount: number;
  passageCount: number;
  bookCount: number;
} {
  const parsed = parseDocument(leafSource);
  const directArtifacts = parsed.artifacts.filter(
    (a) => !(a.kind === "xref" && a.id.startsWith("chain:")),
  );
  const passages = new Set<string>();
  const books = new Set<string>();
  for (const a of directArtifacts) {
    const ref = a.kind === "xref" ? a.from : a.ref;
    passages.add(ref);
    const p = parseRef(ref);
    if (p) books.add(p.book);
  }
  for (const c of parsed.chains) {
    for (const r of c.refs) {
      const p = parseRef(r);
      if (p) books.add(p.book);
    }
  }
  return {
    title: parsed.header.title ?? "Shared Bible Study",
    artifactCount: directArtifacts.length,
    chainCount: parsed.chains.length,
    ruleCount: parsed.rules.length,
    passageCount: passages.size,
    bookCount: books.size,
  };
}

/**
 * Produces a clean, valid, standalone `.leaf` document for either the full study
 * or a query-filtered subsection (chapter, book, tag, Strong's, verse text search, or full QL).
 * The returned `.leaf` never leaks the query syntax used to build it.
 */
export function sliceLeafByQuery(
  source: string,
  rawQuery: string,
  options: SliceLeafOptions = {},
): SliceLeafResult {
  const translation: Translation = options.translation ?? "BSB";
  const provider: StudyProvider = options.provider ?? emptyStudyProvider;
  const doc = parseDocument(source);
  const q = rawQuery.trim();

  if (!q) {
    const formatted = applyTitleOverride(formatDocument(source), options.titleOverride);
    const stats = countStats(formatted);
    return {
      ok: true,
      leafSource: formatted,
      ...stats,
      matchedVerseCount: 0,
      error: null,
    };
  }

  // 1. Direct Bible reference shortcut (e.g. `ROM.8`, `Romans 8`, `Romans`, `Ps 23`)
  const directRef = parseRef(q);
  if (directRef) {
    const scope = directRef.canonical;
    const directArtifacts = doc.artifacts.filter((a) => {
      if (a.kind === "xref" && a.id.startsWith("chain:")) return false;
      if (a.kind === "xref") {
        return refInScope(a.from, scope) || refInScope(scope, a.from);
      }
      return refInScope(a.ref, scope) || refInScope(scope, a.ref);
    });
    const matchedChains = doc.chains.filter((c) =>
      c.refs.some((r) => refInScope(r, scope) || refInScope(scope, r)),
    );
    if (directArtifacts.length === 0 && matchedChains.length === 0) {
      return {
        ok: false,
        leafSource: "",
        title: options.titleOverride?.trim() || humanRefLabel(scope),
        artifactCount: 0,
        chainCount: 0,
        ruleCount: 0,
        passageCount: 0,
        bookCount: 0,
        matchedVerseCount: 0,
        error: `No annotations in your study match ${humanRefLabel(scope)}.`,
      };
    }
    const defaultTitle = options.titleOverride?.trim() || (
      doc.header.title ? `${humanRefLabel(scope)} — ${doc.header.title}` : humanRefLabel(scope)
    );
    const leafSource = emitCleanLeaf(doc, directArtifacts, matchedChains, defaultTitle);
    const stats = countStats(leafSource);
    return {
      ok: true,
      leafSource,
      ...stats,
      matchedVerseCount: 0,
      error: null,
    };
  }

  // 2. Resolve structured QL or natural shorthand into an executable query
  const isExplicitQuery = /^(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\b/i.test(q);
  let resolvedQuery: string;
  if (isExplicitQuery) {
    resolvedQuery = q;
  } else if (/^#[A-Za-z][A-Za-z0-9_-]*$/.test(q)) {
    resolvedQuery = `artifacts where tag = ${q}`;
  } else if (/^[GH]\d{1,5}$/i.test(q)) {
    resolvedQuery = `verses where strongs = ${q.toUpperCase()}`;
  } else {
    const lifted = liftShorthandToQuery(q, provider, doc.header.by ?? "human:reader");
    if (lifted) {
      resolvedQuery = lifted.query;
    } else if (/\b(?:ref|tag|by|actor|verified|trusted|style|rel|plan|tr|date|kind|text|strongs|has)\b/i.test(q)) {
      resolvedQuery = `artifacts where ${q}`;
    } else {
      resolvedQuery = `verses where text ~ "${escapeQuoted(q)}"`;
    }
  }

  const computedMarks = evaluateRules(doc, translation, provider);
  const res = evaluateQuery(resolvedQuery, doc, computedMarks, translation, provider);
  if (!res.ok) {
    return {
      ok: false,
      leafSource: "",
      title: options.titleOverride?.trim() || doc.header.title || "Shared Bible Study",
      artifactCount: 0,
      chainCount: 0,
      ruleCount: 0,
      passageCount: 0,
      bookCount: 0,
      matchedVerseCount: 0,
      error: res.error ?? "Invalid query.",
    };
  }

  let matchedArtifacts: Artifact[] = [];
  let matchedChains: ChainDef[] = [];
  let matchedVerseCount = 0;

  if (res.target === "chains") {
    const chainNames = new Set(res.items.map((it) => it.title));
    const chainLines = new Set(res.items.map((it) => it.sourceLine).filter((n): n is number => typeof n === "number"));
    matchedChains = doc.chains.filter((c) => chainLines.has(c.line) || chainNames.has(c.name));
  } else if (res.target === "verses" || res.target === "chapters") {
    const matchedVerses = new Set<string>();
    const matchedScopes: string[] = [];
    for (const it of res.items) {
      matchedVerses.add(it.ref);
      matchedScopes.push(it.ref);
    }
    matchedVerseCount = res.items.length;
    const matchTarget = res.target;
    matchedArtifacts = doc.artifacts.filter((a) => {
      if (a.kind === "xref" && a.id.startsWith("chain:")) return false;
      const ref = a.kind === "xref" ? a.from : a.ref;
      return refsOverlapMatched(ref, matchTarget, matchedVerses, matchedScopes);
    });
    matchedChains = doc.chains.filter((c) =>
      c.refs.some((r) => refsOverlapMatched(r, matchTarget, matchedVerses, matchedScopes)),
    );
  } else {
    // artifacts | marks | notes | xrefs | reads
    const matchedIds = new Set<string>();
    const matchedLines = new Set<number>();
    for (const it of res.items) {
      matchedIds.add(it.id);
      if (typeof it.sourceLine === "number") matchedLines.add(it.sourceLine);
    }
    matchedArtifacts = doc.artifacts.filter((a) => {
      if (a.kind === "xref" && a.id.startsWith("chain:")) return false;
      return matchedIds.has(a.id) || matchedLines.has(a.line);
    });
  }

  if (matchedArtifacts.length === 0 && matchedChains.length === 0) {
    const note =
      matchedVerseCount > 0
        ? `No annotations in your study sit on the ${matchedVerseCount} matching ${matchedVerseCount === 1 ? "verse" : "verses"}.`
        : "No annotations in your study match this query.";
    return {
      ok: false,
      leafSource: "",
      title: options.titleOverride?.trim() || doc.header.title || "Shared Bible Study",
      artifactCount: 0,
      chainCount: 0,
      ruleCount: 0,
      passageCount: 0,
      bookCount: 0,
      matchedVerseCount,
      error: note,
    };
  }

  const leafSource = emitCleanLeaf(doc, matchedArtifacts, matchedChains, options.titleOverride);
  const stats = countStats(leafSource);
  return {
    ok: true,
    leafSource,
    ...stats,
    matchedVerseCount,
    error: null,
  };
}

// ---------- Zero-dependency URL-fragment compression codec ----------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(raw: string): Uint8Array {
  const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("Shared study exceeds maximum safe size (1 MB).");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

type BunZlibLike = {
  deflateSync?: (data: Uint8Array) => Uint8Array;
  inflateSync?: (data: Uint8Array) => Uint8Array;
};

async function deflateRawBytes(input: Uint8Array): Promise<Uint8Array | null> {
  if (typeof globalThis.CompressionStream === "function") {
    try {
      const cs = new globalThis.CompressionStream("deflate-raw");
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(input.byteLength);
      copy.set(input);
      const writeDone = writer.write(copy).then(() => writer.close());
      const [compressed] = await Promise.all([
        readStreamWithLimit(cs.readable, MAX_DECOMPRESSED_SHARE_BYTES),
        writeDone,
      ]);
      return compressed;
    } catch {
      // Fall through
    }
  }
  const bunZ = (globalThis as { Bun?: BunZlibLike }).Bun;
  if (bunZ?.deflateSync) {
    try {
      return new Uint8Array(bunZ.deflateSync(input));
    } catch {
      return null;
    }
  }
  return null;
}

async function inflateRawBytes(input: Uint8Array): Promise<Uint8Array> {
  if (typeof globalThis.DecompressionStream === "function") {
    const ds = new globalThis.DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    const copy = new Uint8Array(input.byteLength);
    copy.set(input);
    const writeDone = writer.write(copy).then(() => writer.close());
    const [decompressed] = await Promise.all([
      readStreamWithLimit(ds.readable, MAX_DECOMPRESSED_SHARE_BYTES),
      writeDone,
    ]);
    return decompressed;
  }
  const bunZ = (globalThis as { Bun?: BunZlibLike }).Bun;
  if (bunZ?.inflateSync) {
    const out = new Uint8Array(bunZ.inflateSync(input));
    if (out.byteLength > MAX_DECOMPRESSED_SHARE_BYTES) {
      throw new Error("Shared study exceeds maximum safe size (1 MB).");
    }
    return out;
  }
  throw new Error("This browser does not support compressed share links (DecompressionStream missing).");
}

/**
 * Encodes a `.leaf` document into a self-contained `#v1.<deflate-base64url>` hash
 * (falling back to `#v0.<utf8-base64url>` if deflate-raw is unavailable or larger).
 */
export async function encodeShareHash(leafSource: string): Promise<{
  readonly hash: string;
  readonly rawBytes: number;
  readonly hashChars: number;
  readonly tooLarge: boolean;
}> {
  const raw = textEncoder.encode(leafSource);
  const compressed = await deflateRawBytes(raw);
  const useCompressed = compressed !== null && compressed.byteLength < raw.byteLength;
  const payload = useCompressed ? `v1.${bytesToBase64Url(compressed)}` : `v0.${bytesToBase64Url(raw)}`;
  const hash = `#${payload}`;
  return {
    hash,
    rawBytes: raw.byteLength,
    hashChars: hash.length,
    tooLarge: hash.length > MAX_SHARE_HASH_CHARS,
  };
}

export async function buildShareUrl(leafSource: string, origin: string): Promise<EncodedShareLink> {
  const encoded = await encodeShareHash(leafSource);
  const cleanOrigin = origin.replace(/\/+$/, "");
  return {
    ...encoded,
    url: `${cleanOrigin}/s${encoded.hash}`,
  };
}

/**
 * Decodes a `#v1.<deflate-base64url>` or `#v0.<utf8-base64url>` share fragment back to `.leaf`.
 */
export async function decodeShareHash(rawHash: string): Promise<DecodedSharePayload> {
  const clean = rawHash.trim().replace(/^#/, "");
  if (!clean) {
    return { ok: false, source: "", error: "No shared study data was found in this link." };
  }
  try {
    if (clean.startsWith("v1.")) {
      const bytes = base64UrlToBytes(clean.slice(3));
      const inflated = await inflateRawBytes(bytes);
      const source = textDecoder.decode(inflated);
      if (!source.trim()) {
        return { ok: false, source: "", error: "This shared study is empty." };
      }
      return { ok: true, source, error: null };
    }
    if (clean.startsWith("v0.")) {
      const bytes = base64UrlToBytes(clean.slice(3));
      if (bytes.byteLength > MAX_DECOMPRESSED_SHARE_BYTES) {
        return { ok: false, source: "", error: "Shared study exceeds maximum safe size." };
      }
      const source = textDecoder.decode(bytes);
      if (!source.trim()) {
        return { ok: false, source: "", error: "This shared study is empty." };
      }
      return { ok: true, source, error: null };
    }
    return {
      ok: false,
      source: "",
      error: "Unrecognized share link format. Ask the sender for a fresh Interleaf share link.",
    };
  } catch (err) {
    return {
      ok: false,
      source: "",
      error:
        err instanceof Error && err.message.includes("maximum safe size")
          ? err.message
          : "This share link appears truncated or corrupted.",
    };
  }
}

/** Suggests a clean default title for chapter/book/full slices without exposing any query syntax. */
export function defaultShareTitle(
  docTitle: string | null,
  scopeKind: ShareScopeKind,
  currentChapter: string,
): string {
  const base = docTitle?.trim() || "Bible Study";
  if (scopeKind === "full") return base;
  if (scopeKind === "chapter") {
    return `${humanRefLabel(currentChapter)} — ${base}`;
  }
  if (scopeKind === "book") {
    const parsed = parseRef(currentChapter);
    const bookName = parsed ? BOOK_BY_CODE.get(parsed.book)?.name ?? parsed.book : currentChapter;
    return `${bookName} — ${base}`;
  }
  return base;
}

export function slugifyFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || "interleaf-share";
}
