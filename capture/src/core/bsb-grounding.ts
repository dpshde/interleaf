import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import type { BsbVerse, VerbatimSpan } from "./types.js";

const BSB_BASE_URL = "https://interleaf.bible/data/bsb";
const MAX_CHAPTERS_PER_CAPTURE = 4;
const MAX_VERSES_PER_CAPTURE = 220;
const MAX_PROMPT_CHARS = 18_500;

export interface BsbChapterTarget {
  readonly book: string;
  readonly chapter: number;
}

/**
 * Expand canonical USFM refs (e.g. `1SA.13-14`, `ROM.8.1`, `ISA.52.13-53.12`)
 * into unique `(book, chapter)` targets capped for low-latency grounding.
 */
export function extractBsbChapterTargets(
  spans: readonly VerbatimSpan[],
  engine: InterleafEngine,
  chapterHint?: string | null,
): BsbChapterTarget[] {
  const seen = new Set<string>();
  const targets: BsbChapterTarget[] = [];

  const addChapter = (book: string, ch: number) => {
    if (targets.length >= MAX_CHAPTERS_PER_CAPTURE) return;
    if (!Number.isInteger(ch) || ch < 1 || ch > 150) return;
    const key = `${book}.${ch}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ book, chapter: ch });
  };

  const addCanonicalRef = (canonical: string) => {
    const chapRange = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})-(\d{1,3})$/.exec(canonical);
    if (chapRange) {
      const book = chapRange[1];
      const start = Number.parseInt(chapRange[2], 10);
      const end = Number.parseInt(chapRange[3], 10);
      for (let c = start; c <= end && targets.length < MAX_CHAPTERS_PER_CAPTURE; c++) {
        addChapter(book, c);
      }
      return;
    }
    const crossChap = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})\.\d{1,3}-(\d{1,3})\.\d{1,3}$/.exec(canonical);
    if (crossChap) {
      const book = crossChap[1];
      const start = Number.parseInt(crossChap[2], 10);
      const end = Number.parseInt(crossChap[3], 10);
      for (let c = start; c <= end && targets.length < MAX_CHAPTERS_PER_CAPTURE; c++) {
        addChapter(book, c);
      }
      return;
    }
    const singleChap = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})(?:\.\d{1,3}(?:-\d{1,3})?)?$/.exec(canonical);
    if (singleChap) {
      addChapter(singleChap[1], Number.parseInt(singleChap[2], 10));
    }
  };

  if (chapterHint?.trim()) {
    const parsed = engine.parseRef(chapterHint.trim());
    if (parsed) addCanonicalRef(parsed.canonical);
  }
  for (const sp of spans) {
    for (const ref of sp.detectedRefs) {
      addCanonicalRef(ref);
      if (targets.length >= MAX_CHAPTERS_PER_CAPTURE) break;
    }
    if (targets.length >= MAX_CHAPTERS_PER_CAPTURE) break;
  }
  return targets;
}

/** Parse Interleaf's `/data/bsb/<BOOK>.json` payload into typed `BsbVerse[]`. */
export function parseBsbBookJson(raw: unknown): BsbVerse[] {
  if (!raw || typeof raw !== "object") return [];
  const verses = (raw as { verses?: unknown }).verses;
  if (!Array.isArray(verses)) return [];
  const out: BsbVerse[] = [];
  for (const row of verses) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "string") continue;
    const m = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})\.(\d{1,3})$/.exec(row[0]);
    if (!m) continue;
    const entities = Array.isArray(row[2])
      ? row[2].filter((e): e is string => typeof e === "string")
      : undefined;
    out.push({
      ref: row[0],
      book: m[1],
      chapter: Number.parseInt(m[2], 10),
      verse: Number.parseInt(m[3], 10),
      text: row[1],
      ...(entities && entities.length > 0 ? { entities } : {}),
    });
  }
  return out;
}

export type BsbFetcher = (url: string) => Promise<Response>;

const bookCache = new Map<string, readonly BsbVerse[]>();

/**
 * Fetch BSB verses for the requested `(book, chapter)` targets from Interleaf's
 * public CC0 dataset (`https://interleaf.bible/data/bsb/<BOOK>.json`) with per-book caching.
 */
export async function loadBsbVersesForTargets(
  targets: readonly BsbChapterTarget[],
  fetcher: BsbFetcher = (url) => fetch(url),
): Promise<BsbVerse[]> {
  if (targets.length === 0) return [];

  const chaptersByBook = new Map<string, Set<number>>();
  for (const t of targets) {
    let set = chaptersByBook.get(t.book);
    if (!set) {
      set = new Set<number>();
      chaptersByBook.set(t.book, set);
    }
    set.add(t.chapter);
  }

  const results: BsbVerse[] = [];
  await Promise.all(
    Array.from(chaptersByBook.keys()).map(async (book) => {
      if (bookCache.has(book)) return;
      try {
        const res = await fetcher(`${BSB_BASE_URL}/${encodeURIComponent(book)}.json`);
        if (!res.ok) return;
        const json = await res.json();
        const parsed = parseBsbBookJson(json);
        if (parsed.length > 0) {
          bookCache.set(book, parsed);
        }
      } catch {
        // Best-effort grounding — never fail capture if BSB fetch is offline.
      }
    }),
  );

  for (const t of targets) {
    const bookVerses = bookCache.get(t.book);
    if (!bookVerses) continue;
    for (const v of bookVerses) {
      if (v.chapter === t.chapter) {
        results.push(v);
        if (results.length >= MAX_VERSES_PER_CAPTURE) return results;
      }
    }
  }
  return results;
}

export function formatBsbPassageContext(verses: readonly BsbVerse[]): string {
  if (verses.length === 0) return "";
  const lines: string[] = [];
  let totalChars = 0;
  for (const v of verses) {
    const line = `${v.ref}: ${v.text}`;
    if (totalChars + line.length + 1 > MAX_PROMPT_CHARS) break;
    lines.push(line);
    totalChars += line.length + 1;
  }
  return lines.join("\n");
}
