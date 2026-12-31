import { callWasm, getBooksCatalog, type WasmBookCatalogEntry } from "./wasm-bridge";

export type Testament = "OT" | "NT" | "DC";
export type Section =
  | "Torah"
  | "History"
  | "Wisdom"
  | "Prophets"
  | "Gospels"
  | "Acts"
  | "Epistles"
  | "Apocalyptic"
  | "Deuterocanon";

export type Translation = "BSB" | "KJV";
export type Versification = "eng" | "org" | "lxx" | "cath";

export interface BookMeta {
  readonly code: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly testament: Testament;
  readonly section: Section;
  readonly sections: readonly string[];
  readonly chapters: number;
  readonly order: number;
}

export interface VerseEntry {
  readonly ref: string;
  readonly book: string;
  readonly chapter: number;
  readonly verse: number;
  readonly text: Record<Translation, string>;
  readonly entities: readonly string[];
  readonly strongs: readonly string[];
}

export interface StrongsEntry {
  readonly code: string;
  readonly lemma: string;
  readonly translit: string;
  readonly gloss: string;
  readonly definition?: string;
  readonly derivation?: string;
}

export type ChapterBlock =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "para"; readonly poetry: boolean; readonly verses: readonly string[] };

export interface ParsedRef {
  readonly book: string;
  readonly chapter: number | null;
  readonly verseStart: number | null;
  readonly endChapter: number | null;
  readonly verseEnd: number | null;
  readonly canonical: string;
}

const CATALOG: readonly WasmBookCatalogEntry[] = getBooksCatalog();

export const BOOKS: readonly BookMeta[] = CATALOG;
export const PROTESTANT_BOOKS: readonly BookMeta[] = CATALOG.filter((b) => b.testament !== "DC");
export const BOOK_BY_CODE: ReadonlyMap<string, BookMeta> = new Map(CATALOG.map((b) => [b.code, b]));

const ALIAS_TO_CODE = new Map<string, string>();
for (const b of CATALOG) {
  ALIAS_TO_CODE.set(b.code.toLowerCase(), b.code);
  ALIAS_TO_CODE.set(b.name.toLowerCase(), b.code);
  for (const a of b.aliases) {
    ALIAS_TO_CODE.set(a.toLowerCase(), b.code);
    ALIAS_TO_CODE.set(a.replace(/\s+/g, "").toLowerCase(), b.code);
  }
}

export function resolveBookCode(input: string): string | null {
  const cleaned = input.trim().toLowerCase().replace(/\.$/, "");
  return ALIAS_TO_CODE.get(cleaned) ?? ALIAS_TO_CODE.get(cleaned.replace(/\s+/g, "")) ?? null;
}

const REF_CACHE_MAX = 1024;
const parseRefCache = new Map<string, ParsedRef | null>();
const expandRefCache = new Map<string, readonly string[]>();
const labelCache = new Map<string, string>();

/**
 * Single-source-of-truth BCV reference parser backed by Rust `interleaf-core` via WASM.
 */
export function parseRef(raw: string): ParsedRef | null {
  const s = raw.trim();
  if (!s) return null;
  const hit = parseRefCache.get(s);
  if (hit !== undefined) return hit;

  const json = callWasm("wasm_parse_ref", s);
  const res = json === "null" || !json ? null : (JSON.parse(json) as ParsedRef);
  if (parseRefCache.size >= REF_CACHE_MAX) parseRefCache.clear();
  parseRefCache.set(s, res);
  return res;
}

export function expandRefToVerses(
  ref: string,
  _chapterVerseCount?: (book: string, chapter: number) => number,
): readonly string[] {
  const cached = expandRefCache.get(ref);
  if (cached !== undefined) return cached;
  const json = callWasm("wasm_expand_ref", ref);
  const out = json ? (JSON.parse(json) as string[]) : [];
  if (expandRefCache.size >= REF_CACHE_MAX) expandRefCache.clear();
  expandRefCache.set(ref, out);
  return out;
}

export function refInScope(ref: string, scope: string): boolean {
  return callWasm("wasm_ref_in_scope", JSON.stringify({ ref, scope })) === "1";
}

export function humanRefLabel(ref: string): string {
  const hit = labelCache.get(ref);
  if (hit !== undefined) return hit;
  const out = callWasm("wasm_human_ref_label", ref) || ref;
  if (labelCache.size >= REF_CACHE_MAX) labelCache.clear();
  labelCache.set(ref, out);
  return out;
}

export const ROUTE_BIBLE_BASE = "https://route.bible";

const ROUTE_BIBLE_CHAIN_RELS = new Set([
  "quotes",
  "alludes",
  "fulfills",
  "parallel",
  "contrasts",
]);
const ROUTE_BIBLE_MAX_CHAIN_TITLE_LEN = 140;

function routeBiblePathSegment(canonRef: string): string | null {
  const p = parseRef(canonRef);
  if (!p) return null;
  const book = p.book.toLowerCase();
  if (p.chapter === null) {
    return `${book}.1`;
  }
  const ech = p.endChapter ?? p.chapter;
  if (p.verseStart === null) {
    return `${book}.${p.chapter}${ech !== p.chapter ? `-${ech}` : ""}`;
  }
  const ve = p.verseEnd ?? p.verseStart;
  if (ech !== p.chapter) {
    return `${book}.${p.chapter}.${p.verseStart}-${book}.${ech}.${ve}`;
  }
  if (ve !== p.verseStart) {
    return `${book}.${p.chapter}.${p.verseStart}-${ve}`;
  }
  return `${book}.${p.chapter}.${p.verseStart}`;
}

/**
 * Builds the canonical `route.bible` URL for any Bible reference
 * (book, chapter, chapter range, single verse, verse range, or cross-chapter range).
 * Book-only references (e.g. `ROM`) open chapter 1 (`https://route.bible/rom.1`).
 */
export function routeBibleUrl(canonRef: string): string | null {
  const seg = routeBiblePathSegment(canonRef);
  return seg ? `${ROUTE_BIBLE_BASE}/${seg}` : null;
}

/**
 * Builds the canonical `route.bible` multi-passage chain reader URL matching
 * `route.bible`'s `formatMultiPassageReaderHref`:
 * `https://route.bible/gen.3.15,isa.53.5,...?read&chain=Seed+of+the+Woman&rel=fulfills`
 */
export function routeBibleChainUrl(chain: {
  readonly refs: readonly string[];
  readonly name?: string | null;
  readonly rel?: string | null;
}): string | null {
  const segs: string[] = [];
  for (const r of chain.refs) {
    const seg = routeBiblePathSegment(r);
    if (seg) segs.push(seg);
  }
  if (segs.length === 0) return null;
  if (segs.length === 1) return `${ROUTE_BIBLE_BASE}/${segs[0]}`;
  const params = new URLSearchParams();
  params.set("read", "");
  const title = (chain.name ?? "").trim().slice(0, ROUTE_BIBLE_MAX_CHAIN_TITLE_LEN);
  params.set("chain", title || "1");
  const rel = (chain.rel ?? "").trim().toLowerCase();
  if (rel && ROUTE_BIBLE_CHAIN_RELS.has(rel)) {
    params.set("rel", rel);
  }
  const qs = params.toString().replace(/(^|&)read=(&|$)/, "$1read$2");
  return `${ROUTE_BIBLE_BASE}/${segs.join(",")}?${qs}`;
}

export function buildVerseRange(
  anchorRef: string,
  focusRef: string,
): { readonly canonical: string; readonly verses: readonly string[] } {
  const json = callWasm("wasm_build_verse_range", JSON.stringify({ anchor: anchorRef, focus: focusRef }));
  if (!json) return { canonical: anchorRef, verses: [anchorRef] };
  return JSON.parse(json) as { readonly canonical: string; readonly verses: readonly string[] };
}

export function displayVerseNumber(
  verse: VerseEntry,
  viewV11n: Versification,
): { readonly label: string; readonly shifted: boolean; readonly note?: string } {
  if (viewV11n === "org" && verse.book === "PSA" && verse.chapter === 51) {
    return {
      label: `${verse.verse + 2}`,
      shifted: true,
      note: `Hebrew (org) v.${verse.verse + 2} = English (eng) v.${verse.verse} (superscription = vv. 1–2)`,
    };
  }
  if (viewV11n === "lxx" && verse.book === "PSA" && verse.chapter === 51) {
    return {
      label: `${verse.verse + 2}`,
      shifted: true,
      note: `LXX Ps 50:${verse.verse + 2} = English Ps 51:${verse.verse}`,
    };
  }
  return { label: `${verse.verse}`, shifted: false };
}

export function chapterDisplayTitle(chapterRef: string, viewV11n: Versification): string {
  const [book, ch] = chapterRef.split(".");
  const meta = BOOK_BY_CODE.get(book);
  if (!meta) return chapterRef;
  if (viewV11n === "lxx" && book === "PSA" && ch === "51") return "Psalms 50 (LXX) / 51 (eng)";
  if (viewV11n === "org" && book === "PSA" && ch === "51") return "Psalms 51 (Hebrew org, +2 verse offset)";
  return `${meta.name} ${ch}`;
}

export function readerHrefForRef(ref: string): string {
  const parsed = parseRef(ref.replace(/^@/, ""));
  const canon = parsed?.canonical ?? ref.replace(/^@/, "");
  return `/?ref=${encodeURIComponent(canon)}`;
}

export type AtRefSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "at-ref"; readonly text: string; readonly canonical: string };

/** Shared `@Ref` source pattern (reused by both inline `@Ref` linkifying and `.leaf` syntax highlighting). */
export const AT_REF_PATTERN =
  "@[1-4]?\\s*[A-Za-z]+(?:\\s+(?:of|and|the)\\s+[A-Za-z]+)*\\s+\\d+(?::\\d+(?:-\\d+(?::\\d+)?)?|-\\d+)?|@(?:[1-4]?[A-Za-z]+|S3Y|PS2)(?:\\.\\d+(?:\\.\\d+(?:-\\d+(?:\\.\\d+)?)?|-\\d+)?)?";

const AT_REF_RE = new RegExp(`(?:${AT_REF_PATTERN})`, "g");

export function splitTextWithAtRefs(text: string): readonly AtRefSegment[] {
  if (!text.includes("@")) return [{ kind: "text", text }];
  const out: AtRefSegment[] = [];
  let last = 0;

  for (const m of text.matchAll(AT_REF_RE)) {
    const start = m.index ?? 0;
    if (start > 0 && /[A-Za-z0-9._%+-]/.test(text[start - 1])) continue;

    const rawRef = m[0].slice(1);
    const parsed = parseRef(rawRef);
    if (!parsed) continue;
    if (parsed.chapter === null && !/^(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)$/.test(rawRef)) continue;

    if (start > last) out.push({ kind: "text", text: text.slice(last, start) });
    out.push({ kind: "at-ref", text: m[0], canonical: parsed.canonical });
    last = start + m[0].length;
  }

  if (last === 0) return [{ kind: "text", text }];
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

const AMBIGUOUS_LOWERCASE_BOOK_WORDS = new Set([
  "is",
  "re",
  "ex",
  "so",
  "am",
  "in",
  "no",
  "ge",
  "le",
  "pr",
  "da",
]);

const PROSE_REF_RE =
  /(?<![A-Za-z0-9_])(?:([1-4]?\s*[A-Za-z]{2,}(?:\s+(?:of|and|the)\s+[A-Za-z]+)*)\.?\s+(\d{1,3}:\d{1,3}(?:\s*[-–—]\s*\d{1,3}(?::\d{1,3})?)?)|((?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d{1,3}(?:\.\d{1,3}(?:-\d{1,3}(?:\.\d{1,3})?)?|-\d{1,3})?))(?![A-Za-z0-9_])/g;

/**
 * Extracts high-confidence bare Scripture references written in plain note prose
 * (e.g. `Makes me think of 1 Corinthians 7:9` -> `["1CO.7.9"]`), ignoring
 * already-linked `[[REF]]` tokens. Non-normative UI/recommender helper.
 */
export function extractProseRefs(text: string): readonly string[] {
  if (!text) return [];
  const cleaned = text.replace(/\[\[[^\]]+\]\]/g, (m) => " ".repeat(m.length));
  const out: string[] = [];
  const seen = new Set<string>();

  for (const m of cleaned.matchAll(PROSE_REF_RE)) {
    let parsed: ParsedRef | null = null;
    if (m[1] && m[2]) {
      const rawBook = m[1].trim();
      const rawNums = m[2].replace(/\s+/g, "");
      if (
        rawBook.length === 2 &&
        rawBook === rawBook.toLowerCase() &&
        AMBIGUOUS_LOWERCASE_BOOK_WORDS.has(rawBook)
      ) {
        continue;
      }
      parsed = parseRef(`${rawBook} ${rawNums}`);
      if (!parsed && /^[1-3]\s+/.test(rawBook)) {
        const strippedBook = rawBook.replace(/^[1-3]\s+/, "");
        if (
          !(
            strippedBook.length === 2 &&
            strippedBook === strippedBook.toLowerCase() &&
            AMBIGUOUS_LOWERCASE_BOOK_WORDS.has(strippedBook)
          )
        ) {
          parsed = parseRef(`${strippedBook} ${rawNums}`);
        }
      }
    } else if (m[3]) {
      parsed = parseRef(m[3]);
    }
    if (!parsed) continue;
    if (!seen.has(parsed.canonical)) {
      seen.add(parsed.canonical);
      out.push(parsed.canonical);
    }
  }
  return out;
}
