import { createInterleafSync, type InterleafEngine } from "../../../packages/interleaf/index.js";
import { getInterleafWasmUrl } from "./interleaf-bridge.js";
import type { SpanRouteDecision, VerbatimSpan, ZeroProseSpanPlan } from "./types.js";
import { inferXrefRel, isDependentContinuation } from "./verbatim.js";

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
  search(query: string, limit?: number, translation?: "BSB" | "KJV"): OfflineSearchResponse;
  extractSpans?(text: string): ReturnType<InterleafEngine["extractSpans"]>;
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
 * Instantiate an offline `v6-Det` Scripture search engine through `packages/interleaf`
 * from WASM bytes, 3-column corpus TSV (`ref\tbsb\tkjv`), and SearchPackV3 JSON bytes.
 */
export async function createOfflineSearchEngine(
  wasmBytes: Uint8Array | ArrayBuffer,
  corpusTsv: string,
  searchPackBytes: Uint8Array,
  extractPackBytes?: Uint8Array | null,
): Promise<OfflineSearchEngine> {
  const buf = wasmBytes instanceof Uint8Array ? wasmBytes : new Uint8Array(wasmBytes);
  const rawBuf = new ArrayBuffer(buf.byteLength);
  new Uint8Array(rawBuf).set(buf);
  const mod = await WebAssembly.compile(rawBuf);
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

const XREF_ALLUSION_RE =
  /\b(?:which\s+reminds\s+me\s+of|reminds\s+me\s+of|just\s+like|similar\s+to|echoes|parallels|alludes\s+to|contrasts\s+with)\s+(.+)$/i;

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

function isChapterLevelRef(ref: string): { book: string; startCh: number; endCh: number } | null {
  const range = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})-(\d{1,3})$/.exec(ref);
  if (range) {
    return {
      book: range[1],
      startCh: Number.parseInt(range[2], 10),
      endCh: Number.parseInt(range[3], 10),
    };
  }
  const single = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})$/.exec(ref);
  if (single) {
    const ch = Number.parseInt(single[2], 10);
    return { book: single[1], startCh: ch, endCh: ch };
  }
  return null;
}

function sameLocalPassage(a: OfflineSearchHit, b: OfflineSearchHit): boolean {
  return a.book === b.book && Math.abs(a.chapter - b.chapter) <= 1 && Math.abs(a.verse - b.verse) <= 3;
}

/**
 * Upgrade a deterministic offline capture plan using Interleaf's 31k-verse `v6-Det` search engine:
 * 1. Places unreferenced Scripture quotes & scenes across all 66 books (`$0`, zero AI) while
 *    strictly rejecting errands & vague devotionals via score + margin + content-overlap guards.
 * 2. Refines chapter-level notes (e.g. `@1CO.10`) to exact verses inside that chapter when confident.
 * 3. Extracts unreferenced inline cross-reference allusions (`"which reminds me of David telling Goliath..."`).
 */
export function applyOfflineSearchToPlan(
  spans: readonly VerbatimSpan[],
  basePlan: ZeroProseSpanPlan,
  engine: InterleafEngine,
  searchEngine: OfflineSearchEngine,
): { plan: Record<string, SpanRouteDecision>; upgradedCount: number; xrefCount: number } {
  const next: Record<string, SpanRouteDecision> = {};
  for (const [k, v] of Object.entries(basePlan)) next[k] = { ...v };

  const bookNameByCode = new Map<string, string>();
  for (const b of engine.booksCatalog()) bookNameByCode.set(b.code, b.name);

  let upgradedCount = 0;
  let xrefCount = 0;

  for (const sp of spans) {
    const key = `s${sp.id}`;
    const decision = next[key];
    if (!decision) continue;
    if (decision.kind === "header" || decision.kind === "xref") continue;

    // Split off optional inline xref allusion clause so it doesn't distort main verse scoring
    let mainQuery = sp.rawText;
    let extractedXref: { ref: string; rel: SpanRouteDecision["rel"] } | null = null;
    const mlDoc =
      searchEngine.extractPackLoaded && searchEngine.extractSpans
        ? searchEngine.extractSpans(sp.rawText)
        : null;

    if (
      mlDoc?.ok &&
      mlDoc.spans.length > 0 &&
      sp.detectedRefs.length === 0 &&
      mlDoc.spans.every((s) => s.role === "noise" && s.roleConf >= 0.78)
    ) {
      if (decision.kind !== "filter") {
        next[key] = {
          kind: "filter",
          ref: "",
          to_ref: "",
          rel: "see",
          confidence: "high",
          filter_reason: "non_scripture_clutter",
        };
      }
      continue;
    }

    const xm = XREF_ALLUSION_RE.exec(sp.rawText);
    if (xm && xm[1] && xm[1].trim().split(/\s+/).length >= 4 && !decision.to_ref) {
      const clause = xm[1].trim();
      const xRes = searchEngine.search(clause, 6);
      const x1 = xRes.results[0];
      const x2 = xRes.results[1];
      const xRatio = x1 && x2 && x2.score > 0 ? x1.score / x2.score : x1 ? 2.5 : 0;
      const xOverlap = x1 ? countVerseContentOverlap(clause, x1.text) : 0;
      const xStrongEntity = x1 && x1.score >= 90 && xRatio >= 1.5 && xOverlap >= 1;
      const xStrongText =
        x1 &&
        x1.score >= 55 &&
        (xRatio >= 1.4 || (x2 && sameLocalPassage(x1, x2)) || x1.score >= 95) &&
        xOverlap >= 2;
      if (x1 && (xStrongEntity || xStrongText)) {
        extractedXref = {
          ref: x1.ref,
          rel: inferXrefRel(xm[0]) === "see" ? "alludes" : inferXrefRel(xm[0]),
        };
        const before = sp.rawText.slice(0, xm.index).trim();
        if (before.split(/\s+/).length >= 4) mainQuery = before;
      }
    } else if (mlDoc?.ok && !decision.to_ref) {
      const paraSpans = mlDoc.spans.filter(
        (s) => s.role === "paraphrase" && s.roleConf >= 0.55 && s.text.trim().split(/\s+/).length >= 3,
      );
      const commSpans = mlDoc.spans.filter(
        (s) => s.role === "commentary" && s.roleConf >= 0.5 && s.text.trim().split(/\s+/).length >= 2,
      );
      if (paraSpans.length > 0 && commSpans.length > 0) {
        const pSpan = paraSpans[0];
        const xRes = searchEngine.search(pSpan.text.trim(), 6);
        const x1 = xRes.results[0];
        const x2 = xRes.results[1];
        const xRatio = x1 && x2 && x2.score > 0 ? x1.score / x2.score : x1 ? 2.5 : 0;
        const xOverlap = x1 ? countVerseContentOverlap(pSpan.text, x1.text) : 0;
        if (
          x1 &&
          ((x1.score >= 90 && xRatio >= 1.5 && xOverlap >= 1) ||
            (x1.score >= 55 && (xRatio >= 1.4 || (x2 && sameLocalPassage(x1, x2)) || x1.score >= 95) && xOverlap >= 2))
        ) {
          extractedXref = {
            ref: x1.ref,
            rel: pSpan.xrefRel === "see" ? "alludes" : pSpan.xrefRel,
          };
          const commText = commSpans.map((c) => c.text.trim()).join(" ");
          if (commText.split(/\s+/).length >= 3) mainQuery = commText;
        }
      }
    }

    // Case 1: Unreferenced span currently filtered (`ambiguous_no_clear_ref`) -> try 31k-verse search
    if (decision.kind === "filter" && decision.filter_reason === "ambiguous_no_clear_ref") {
      if (mainQuery.split(/\s+/).length < 4) continue;

      const res = searchEngine.search(mainQuery, 8);
      const top1 = res.results[0];
      const top2 = res.results[1];
      if (!top1) continue;
      const ratio = top2 && top2.score > 0 ? top1.score / top2.score : 9.9;
      const overlap = countVerseContentOverlap(mainQuery, top1.text);
      const nearSame = top2 ? sameLocalPassage(top1, top2) : false;
      const strongEntityHit = top1.score >= 100 && ratio >= 2.0 && overlap >= 1;
      const strongTextHit =
        overlap >= 2 &&
        ((top1.score >= 52 && (ratio >= 1.5 || nearSame || top1.score >= 120)) ||
          (top1.score >= 32 && ratio >= 1.4));

      if (strongEntityHit || strongTextHit) {
        next[key] = {
          kind: "note",
          ref: top1.ref,
          to_ref: extractedXref && extractedXref.ref !== top1.ref ? extractedXref.ref : "",
          rel: extractedXref && extractedXref.ref !== top1.ref ? extractedXref.rel : "see",
          confidence: "medium",
          filter_reason: "none",
        };
        upgradedCount++;
        if (extractedXref && extractedXref.ref !== top1.ref) xrefCount++;
      }
      continue;
    }

    // Case 2: Kept note still sitting on a broad chapter -> try chapter-scoped v6-Det refinement
    if (decision.kind === "note") {
      // Paraphrase-as-xref rule: when a bare paraphrase bullet/line sits under an active passage
      // and matches a verse *outside* that passage, emit a clean `xref -> TARGET` on the active passage.
      const isMlParaphrase =
        Boolean(mlDoc?.ok) &&
        (mlDoc?.spans.length ?? 0) > 0 &&
        mlDoc!.spans.every((s) => s.role === "paraphrase" && s.roleConf >= 0.55);
      const rawWordCount = sp.rawText.trim().split(/\s+/).filter(Boolean).length;
      if (
        sp.detectedRefs.length === 0 &&
        !decision.to_ref &&
        (isMlParaphrase || (rawWordCount >= 4 && rawWordCount <= 14))
      ) {
        const pRes = searchEngine.search(sp.rawText, 6);
        const p1 = pRes.results[0];
        const p2 = pRes.results[1];
        const pRatio = p1 && p2 && p2.score > 0 ? p1.score / p2.score : p1 ? 2.5 : 0;
        const pOverlap = p1 ? countVerseContentOverlap(sp.rawText, p1.text) : 0;
        const mlMatch =
          isMlParaphrase &&
          ((p1 && p1.score >= 90 && pRatio >= 1.5 && pOverlap >= 1) ||
            (p1 &&
              p1.score >= 55 &&
              (pRatio >= 1.4 || (p2 && sameLocalPassage(p1, p2)) || p1.score >= 95) &&
              pOverlap >= 2));
        const verbatimQuoteMatch =
          !isMlParaphrase &&
          Boolean(p1) &&
          rawWordCount <= 12 &&
          p1!.score >= 65 &&
          pRatio >= 1.5 &&
          pOverlap >= 2;
        if (
          p1 &&
          !engine.refInScope(p1.ref, decision.ref) &&
          p1.ref !== decision.ref &&
          (mlMatch || verbatimQuoteMatch)
        ) {
          const mlRel = isMlParaphrase ? mlDoc!.spans[0].xrefRel : "alludes";
          const rel = mlRel === "see" ? "alludes" : mlRel;
          next[key] = {
            kind: "xref",
            ref: decision.ref,
            to_ref: p1.ref,
            rel,
            confidence: "medium",
            filter_reason: "none",
          };
          xrefCount++;
          continue;
        }
      }

      let updatedRef = decision.ref;
      let updatedConfidence = decision.confidence;
      const chScope = isChapterLevelRef(decision.ref);
      if (chScope && !isDependentContinuation(sp.rawText) && mainQuery.split(/\s+/).length >= 4) {
        const bookName = bookNameByCode.get(chScope.book) ?? chScope.book;
        const scopedQuery =
          chScope.startCh === chScope.endCh
            ? `${bookName} ${chScope.startCh} ${mainQuery}`
            : `${bookName} ${mainQuery}`;
        const sRes = searchEngine.search(scopedQuery, 15);
        const inScope = sRes.results.filter(
          (r) => r.book === chScope.book && r.chapter >= chScope.startCh && r.chapter <= chScope.endCh,
        );
        const s1 = inScope[0];
        const s2 = inScope[1];
        if (s1) {
          const sRatio = s2 && s2.score > 0 ? s1.score / s2.score : 2.0;
          const sOverlap = countVerseContentOverlap(mainQuery, s1.text);
          if (sOverlap >= 1 && ((s1.score >= 22 && sRatio >= 1.22) || s1.score >= 55)) {
            updatedRef = s1.ref;
            updatedConfidence = "medium";
            upgradedCount++;
          }
        }
      }

      // Attach extracted inline xref allusion on any kept note (even if already grounded to exact verse!)
      let updatedToRef = decision.to_ref;
      let updatedRel = decision.rel;
      if (extractedXref && !decision.to_ref && extractedXref.ref !== updatedRef) {
        updatedToRef = extractedXref.ref;
        updatedRel = extractedXref.rel;
        xrefCount++;
      }

      if (updatedRef !== decision.ref || updatedToRef !== decision.to_ref) {
        next[key] = {
          ...decision,
          ref: updatedRef,
          confidence: updatedConfidence,
          to_ref: updatedToRef,
          rel: updatedRel,
        };
      }
    }
  }

  return { plan: next, upgradedCount, xrefCount };
}
