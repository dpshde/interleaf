import { createInterleafSync, type InterleafEngine } from "../../../packages/interleaf/index.js";
import { getInterleafWasmUrl } from "./interleaf-bridge.js";
import type { BsbVerse, SpanRouteDecision, VerbatimSpan, ZeroProseSpanPlan } from "./types.js";
import { buildCapturePlanSpans } from "./verbatim.js";

const DEFAULT_CORPUS_PACK_URL = "https://interleaf.bible/pack/corpus-web.ilpack";
const DEFAULT_SEARCH_PACK_URL = "https://interleaf.bible/pack/search-pack.json";
const DEFAULT_EXTRACT_PACK_URL = "https://interleaf.bible/pack/extract-pack.json";

export interface OfflineSearchHit {
  readonly ref: string;
  readonly book: string;
  readonly chapter: number;
  readonly verse: number;
  readonly text: string;
  readonly score: number;
}

export interface OfflineSearchResponse {
  readonly ok: boolean;
  readonly packLoaded: boolean;
  readonly results: readonly OfflineSearchHit[];
}

export interface OfflineSearchEngine {
  readonly verseCount: number;
  readonly extractPackLoaded?: boolean;
  readonly wasmEngine: InterleafEngine;
  search(query: string, limit?: number, translation?: "BSB" | "KJV"): OfflineSearchResponse;
  extractSpans?(text: string): ReturnType<InterleafEngine["extractSpans"]>;
  planCapture(request: Parameters<InterleafEngine["planCapture"]>[0]): ReturnType<InterleafEngine["planCapture"]>;
}

function sanitizeTsvCell(s: string): string {
  if (s.indexOf("\t") === -1 && s.indexOf("\n") === -1 && s.indexOf("\r") === -1) return s;
  return s.replace(/[\t\r\n]+/g, " ");
}

/**
 * Zero-dependency minimal ILPK v1 decoder: reads only the book table, entity table (skipped),
 * verse refs, and BSB + KJV text streams to produce the 3-column TSV (`ref\tbsb\tkjv`)
 * consumed by Interleaf's `wasm_load_corpus`. Stops immediately after verse text.
 */
export function decodeIlpackToSearchTsv(bytes: Uint8Array): string {
  if (bytes.length < 10) throw new Error("ILPK: truncated header");
  if (bytes[0] !== 0x49 || bytes[1] !== 0x4c || bytes[2] !== 0x50 || bytes[3] !== 0x4b) {
    throw new Error("ILPK: invalid magic");
  }
  if (bytes[4] !== 1) throw new Error(`ILPK: unsupported version ${bytes[4]}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const expectedLen = view.getUint32(6, true);
  const data = bytes.subarray(10);
  if (data.length !== expectedLen) {
    throw new Error(`ILPK: length mismatch (${data.length} != ${expectedLen})`);
  }

  const decoder = new TextDecoder("utf-8");
  let pos = 0;

  const readUvarint = (): number => {
    let shift = 0;
    let result = 0;
    while (true) {
      if (pos >= data.length) throw new Error("ILPK: truncated varint");
      const b = data[pos++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return result >>> 0;
      shift += 7;
    }
  };

  const readStr = (): string => {
    const n = readUvarint();
    if (pos + n > data.length) throw new Error("ILPK: truncated string");
    if (n === 0) return "";
    const s = decoder.decode(data.subarray(pos, pos + n));
    pos += n;
    return s;
  };

  // 1. Book code table
  const bookCount = readUvarint();
  const books: string[] = new Array(bookCount);
  for (let i = 0; i < bookCount; i++) books[i] = readStr();

  // 2. Skip entity string table (not needed for 3-column search TSV)
  const entCount = readUvarint();
  for (let i = 0; i < entCount; i++) {
    const n = readUvarint();
    pos += n;
  }

  // 3. Verse refs
  const verseCount = readUvarint();
  const refs: string[] = new Array(verseCount);
  for (let i = 0; i < verseCount; i++) {
    const bk = books[data[pos++]];
    const ch = readUvarint();
    const vn = readUvarint();
    refs[i] = `${bk}.${ch}.${vn}`;
  }

  // 3b. Interleaved BSB + KJV text -> 3-column TSV
  const lines: string[] = new Array(verseCount);
  for (let i = 0; i < verseCount; i++) {
    const bsb = sanitizeTsvCell(readStr());
    const kjvLen = readUvarint();
    let kjv: string;
    if (kjvLen === 0) {
      kjv = bsb;
    } else {
      if (pos + kjvLen > data.length) throw new Error("ILPK: truncated KJV text");
      kjv = sanitizeTsvCell(decoder.decode(data.subarray(pos, pos + kjvLen)));
      pos += kjvLen;
    }
    lines[i] = `${refs[i]}\t${bsb}\t${kjv}`;
  }
  return lines.join("\n");
}

/**
 * Instantiate an offline `v6-Det` + `il-bert-q8-v1` Scripture engine through `packages/interleaf`
 * from a pre-compiled `WebAssembly.Module` (Cloudflare Workers compatible) or raw WASM bytes,
 * 3-column corpus TSV (`ref\tbsb\tkjv`), SearchPackV3 JSON bytes, and optional ExtractPack bytes.
 */
export async function createOfflineSearchEngine(
  wasmModuleOrBytes: WebAssembly.Module | Uint8Array | ArrayBuffer,
  corpusTsv: string,
  searchPackBytes: Uint8Array,
  extractPackBytes?: Uint8Array | null,
): Promise<OfflineSearchEngine> {
  let mod: WebAssembly.Module;
  if (wasmModuleOrBytes instanceof WebAssembly.Module) {
    mod = wasmModuleOrBytes;
  } else {
    const buf = wasmModuleOrBytes instanceof Uint8Array ? wasmModuleOrBytes : new Uint8Array(wasmModuleOrBytes);
    const rawBuf = new ArrayBuffer(buf.byteLength);
    new Uint8Array(rawBuf).set(buf);
    mod = await WebAssembly.compile(rawBuf);
  }
  const wasmEngine = createInterleafSync(mod);

  const verseCount = wasmEngine.loadCorpus(corpusTsv);
  const packMeta = wasmEngine.loadSearchPack(searchPackBytes);
  if (!packMeta?.ok) {
    throw new Error(`Failed to load v6-Det search pack: ${JSON.stringify(packMeta)}`);
  }
  let extractPackLoaded = false;
  if (extractPackBytes && extractPackBytes.byteLength > 0) {
    const extMeta = wasmEngine.loadExtractPack(extractPackBytes);
    extractPackLoaded = Boolean(extMeta?.ok);
  }

  const engine: OfflineSearchEngine = {
    verseCount: packMeta.n ?? verseCount,
    extractPackLoaded,
    wasmEngine,
    search(query: string, limit = 10, translation: "BSB" | "KJV" = "BSB"): OfflineSearchResponse {
      const parsed = wasmEngine.searchScripture(query, {
        activeTranslation: translation,
        limit,
        ignoreBookHint: false,
      });
      return {
        ok: Boolean(parsed.ok),
        packLoaded: Boolean(parsed.packLoaded),
        results: Array.isArray(parsed.results) ? parsed.results : [],
      };
    },
    extractSpans(text: string) {
      return wasmEngine.extractSpans(text);
    },
    planCapture(request) {
      return wasmEngine.planCapture(request);
    },
  };

  // Warm up lazy WAND index once
  engine.search("hope", 1);
  return engine;
}

let browserSearchPromise: Promise<OfflineSearchEngine | null> | null = null;

/**
 * Lazily fetch and cache Interleaf's CC0 31k-verse corpus (`3.1 MB` br) and `v6-Det`
 * search pack (`1.1 MB` br) directly in the browser. Returns `null` on offline/network error
 * so Capture degrades cleanly to chapter-only BSB grounding.
 */
export function getBrowserOfflineSearch(
  wasmUrl = getInterleafWasmUrl(),
  corpusUrl = DEFAULT_CORPUS_PACK_URL,
  packUrl = DEFAULT_SEARCH_PACK_URL,
  extractUrl = DEFAULT_EXTRACT_PACK_URL,
): Promise<OfflineSearchEngine | null> {
  if (browserSearchPromise) return browserSearchPromise;
  browserSearchPromise = (async () => {
    try {
      const [wasmRes, corpusRes, packRes, extractRes] = await Promise.all([
        fetch(wasmUrl),
        fetch(corpusUrl),
        fetch(packUrl),
        fetch(extractUrl).catch(() => null),
      ]);
      if (!wasmRes.ok || !corpusRes.ok || !packRes.ok) return null;
      const [wasmBuf, corpusBuf, packBuf, extractBuf] = await Promise.all([
        wasmRes.arrayBuffer(),
        corpusRes.arrayBuffer(),
        packRes.arrayBuffer(),
        extractRes && extractRes.ok ? extractRes.arrayBuffer() : Promise.resolve(null),
      ]);
      const corpusTsv = decodeIlpackToSearchTsv(new Uint8Array(corpusBuf));
      return await createOfflineSearchEngine(
        wasmBuf,
        corpusTsv,
        new Uint8Array(packBuf),
        extractBuf ? new Uint8Array(extractBuf) : null,
      );
    } catch {
      browserSearchPromise = null;
      return null;
    }
  })();
  return browserSearchPromise;
}

// Generic words excluded from content-word overlap verification so vague devotionals
// ("God is faithful even when life feels heavy") don't falsely match random verses.
const OVERLAP_STOPWORDS = new Set([
  "all", "and", "any", "are", "bit", "but", "buy", "can", "day", "did", "few", "for", "gas",
  "get", "god", "got", "had", "has", "her", "him", "his", "how", "its", "let", "lol", "man",
  "may", "mom", "new", "not", "now", "off", "old", "one", "our", "out", "own", "put", "say",
  "see", "she", "the", "too", "two", "use", "was", "way", "who", "why", "yet", "you",
  "about", "after", "again", "also", "been", "before", "being", "between", "could", "does",
  "even", "every", "feel", "feels", "felt", "from", "have", "here", "himself", "into", "just",
  "know", "life", "like", "literally", "lord", "made", "make", "makes", "more", "most", "much",
  "never", "only", "other", "ours", "over", "really", "said", "says", "seem", "seems", "should",
  "show", "shows", "some", "still", "such", "than", "that", "their", "them", "then", "there",
  "these", "they", "thing", "things", "think", "this", "those", "through", "very", "want",
  "were", "what", "when", "where", "which", "while", "will", "with", "without", "would", "your",
]);

function extractContentWords(text: string): Set<string> {
  const out = new Set<string>();
  const words = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/);
  for (const w of words) {
    if (w.length >= 3 && !OVERLAP_STOPWORDS.has(w)) out.add(w);
  }
  return out;
}

/** Count distinctive content-word (or 5-char stem) overlaps between a note and a verse. */
export function countVerseContentOverlap(query: string, verseText: string): number {
  const qWords = extractContentWords(query);
  const vWords = extractContentWords(verseText);
  let hits = 0;
  for (const w of qWords) {
    if (vWords.has(w)) {
      hits++;
      continue;
    }
    if (w.length >= 5) {
      const stem = w.slice(0, 5);
      for (const vw of vWords) {
        if (vw.startsWith(stem)) {
          hits++;
          break;
        }
      }
    }
  }
  return hits;
}

/**
 * Upgrade a deterministic offline capture plan using Interleaf's single-source Rust
 * `plan_capture` engine (`il-bert-q8-v1` + 31k-verse `v6-Det` + BSB grounding).
 */
export function applyOfflineSearchToPlan(
  spans: readonly VerbatimSpan[],
  basePlan: ZeroProseSpanPlan,
  engine: InterleafEngine,
  searchEngine: OfflineSearchEngine,
  chapterHint?: string | null,
  bsbVerses: readonly BsbVerse[] = [],
): { plan: Record<string, SpanRouteDecision>; upgradedCount: number; xrefCount: number } {
  const refDateIso = new Date().toISOString().slice(0, 10);
  let effectiveHint = chapterHint ?? null;
  if (chapterHint === undefined && spans.length > 0) {
    const first = spans[0];
    const firstDec = basePlan[`s${first.id}`];
    if (firstDec?.kind === "note" && first.detectedRefs.length === 0 && firstDec.ref) {
      effectiveHint = firstDec.ref;
    }
  }
  const result = searchEngine.planCapture({
    spans: buildCapturePlanSpans(spans, engine, refDateIso),
    chapterHint: effectiveHint,
    today: refDateIso,
    bsbVerses: bsbVerses.map((v) => ({
      ref: v.ref,
      text: v.text,
      ...(v.entities ? { entities: v.entities } : {}),
    })),
  });
  return {
    plan: { ...result.plan },
    upgradedCount: result.upgradedCount,
    xrefCount: result.xrefCount,
  };
}
