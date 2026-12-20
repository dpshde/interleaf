import type { InterleafEngine } from "../../../packages/interleaf/index.js";
import type { BsbVerse, VerbatimSpan } from "./types.js";

const BSB_BASE_URL = "https://interleaf.bible/data/bsb";
const MAX_CHAPTERS_PER_CAPTURE = 4;
const MAX_VERSES_PER_CAPTURE = 220;
const MAX_PROMPT_CHARS = 18_500;

const STOPWORDS = new Set([
  "a", "about", "after", "all", "also", "am", "an", "and", "any", "are", "as", "at",
  "be", "because", "been", "before", "being", "between", "bit", "both", "but", "by",
  "can", "could", "did", "do", "does", "done", "even", "every", "for", "from", "get",
  "got", "had", "has", "have", "he", "her", "here", "him", "himself", "his", "honestly",
  "how", "i", "if", "im", "in", "into", "is", "it", "its", "just", "like", "literally",
  "lol", "made", "make", "makes", "may", "me", "more", "most", "much", "my", "no", "not",
  "now", "of", "on", "one", "only", "or", "other", "our", "out", "over", "own", "probably",
  "quite", "rather", "really", "said", "says", "see", "seem", "seems", "she", "should",
  "so", "some", "still", "such", "than", "that", "the", "their", "them", "then", "there",
  "these", "they", "thing", "think", "this", "those", "through", "to", "too", "up", "us",
  "very", "was", "we", "were", "what", "when", "where", "whether", "which", "while", "who",
  "whom", "will", "with", "without", "would", "you", "your",
]);

const KINSHIP_OR_GENERIC_NOUNS = new Set([
  "son", "sons", "father", "fathers", "mother", "daughter", "daughters", "brother",
  "brothers", "sister", "sisters", "wife", "husband", "king", "kings", "lord", "god",
  "man", "men", "woman", "women", "people", "person", "child", "children", "day",
  "days", "time", "times", "place", "hand", "hands", "word", "words", "name", "house",
  "land", "city", "israel", "israelites", "philistines", "troops", "army",
]);

/** Compact translation-equivalence groups (BSB <-> ESV/NASB/NIV/KJV/everyday reflection wording). */
const SYNONYM_GROUPS: readonly (readonly string[])[] = [
  ["vow", "oath", "curse", "cursed", "swear", "swore", "sworn", "pledge"],
  ["valiant", "brave", "mighty", "courageous", "strong", "strength", "warrior"],
  ["attached", "enlist", "enlisted", "took", "recruited", "gathered"],
  ["hinder", "restrain", "prevent", "stop", "keep"],
  ["saving", "save", "saved", "deliver", "deliverance", "victory"],
  ["armor", "armour", "bearer", "bear", "bearing", "carrying"],
  ["unintentionally", "unknowingly", "unaware", "ignorantly", "heard"],
  ["breaking", "broke", "broken", "tasted", "ate", "eat", "eaten", "honey", "honeycomb"],
  ["prideful", "proud", "arrogant", "foolishly", "foolish", "presumptuous"],
  ["consulting", "consult", "inquire", "inquired", "ask", "asked"],
  ["loyalty", "loyal", "faithful", "heart", "soul"],
  ["condemnation", "condemned", "guilty", "acquittal"],
  ["shepherd", "flock", "pastures", "sheep"],
  ["resentment", "angry", "anger", "bitter", "older", "elder"],
];

const SYNONYM_MAP = new Map<string, readonly string[]>();
for (const group of SYNONYM_GROUPS) {
  for (const w of group) {
    SYNONYM_MAP.set(w, group);
  }
}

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

function tokenizeContentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

function extractQuotedSubstrings(text: string): string[] {
  const out: string[] = [];
  const re = /["“]([^"”]{10,})["”]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push(m[1].trim());
  }
  return out;
}

function filterVersesForActiveRef(
  activeRef: string,
  verses: readonly BsbVerse[],
): BsbVerse[] {
  const chapRange = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})-(\d{1,3})$/.exec(activeRef);
  if (chapRange) {
    const book = chapRange[1];
    const start = Number.parseInt(chapRange[2], 10);
    const end = Number.parseInt(chapRange[3], 10);
    return verses.filter((v) => v.book === book && v.chapter >= start && v.chapter <= end);
  }
  const singleChap = /^([1-4]?[A-Z]{2,3}|S3Y|PS2)\.(\d{1,3})$/.exec(activeRef);
  if (singleChap) {
    const book = singleChap[1];
    const ch = Number.parseInt(singleChap[2], 10);
    return verses.filter((v) => v.book === book && v.chapter === ch);
  }
  return [];
}

function buildVerseIndex(scopeVerses: readonly BsbVerse[]) {
  const df = new Map<string, number>();
  const entityTokens = new Set<string>();
  for (const v of scopeVerses) {
    if (v.entities) {
      for (const ent of v.entities) {
        for (const t of tokenizeContentWords(ent)) entityTokens.add(t);
      }
    }
  }
  const verseTokens = scopeVerses.map((v) => {
    const toks = tokenizeContentWords(v.text);
    const expanded = new Set<string>();
    for (const t of toks) {
      expanded.add(t);
      const syns = SYNONYM_MAP.get(t);
      if (syns) for (const s of syns) expanded.add(s);
    }
    for (const u of expanded) {
      df.set(u, (df.get(u) ?? 0) + 1);
    }
    const bigrams = new Set<string>();
    for (let i = 0; i + 1 < toks.length; i++) {
      bigrams.add(`${toks[i]} ${toks[i + 1]}`);
    }
    return { verse: v, toks, expanded, bigrams };
  });
  const N = scopeVerses.length;
  const maxIdf = Math.log((N + 1) / 1.5) + 0.5;
  const idf = (tok: string): number => {
    const freq = df.get(tok) ?? 0;
    if (freq === 0) return 0;
    return (Math.log((N + 1) / (freq + 0.5)) + 0.5) / maxIdf;
  };
  return { verseTokens, entityTokens, idf, df, N };
}

function scoreTokensAgainstVerses(
  queryTokens: readonly string[],
  index: ReturnType<typeof buildVerseIndex>,
): Array<{
  ref: string;
  score: number;
  matchedUnique: number;
  maxEventIdf: number;
}> {
  const uniqueQuery = Array.from(new Set(queryTokens));
  const queryBigrams = new Set<string>();
  for (let i = 0; i + 1 < queryTokens.length; i++) {
    queryBigrams.add(`${queryTokens[i]} ${queryTokens[i + 1]}`);
  }

  const scored = index.verseTokens.map((entry) => {
    let score = 0;
    let matchedUnique = 0;
    let maxEventIdf = 0;
    for (const q of uniqueQuery) {
      if (entry.expanded.has(q)) {
        const w = index.idf(q);
        score += w;
        matchedUnique++;
        if (!index.entityTokens.has(q) && !KINSHIP_OR_GENERIC_NOUNS.has(q) && w > maxEventIdf) {
          maxEventIdf = w;
        }
      }
    }
    for (const bg of queryBigrams) {
      if (entry.bigrams.has(bg)) score += 0.55;
    }
    return { ref: entry.verse.ref, score, matchedUnique, maxEventIdf };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored;
}

const FOLLOW_UP_START_RE =
  /^(?:seems?\s+like|this\s+(?:also\s+)?(?:shows|reminds|makes|means|highlights|echoes|parallels|contrasts)|that\s+(?:also\s+)?(?:shows|means|reminds)|notice\b|here\b|it\s+(?:shows|reminds|feels)|what\s+a\b)/i;

const DEPENDENT_LINE_START_RE =
  /^(?:and\s+then|and|but|so|yet|because|however|therefore|instead|seems?\s+like|makes?\s+me)\b|\b(?:makes?\s+me\s+think\s+(?:this|that)|(?:this|that)\s+even\s+more)\b/i;

const EXTERNAL_ALLUSION_RE =
  /\b(?:reminds?\s+me\s+of|echoes?|echoing|parallels?\s+with|contrasts?\s+with|just\s+like\s+[A-Z])\b/i;

/**
 * Deterministically ground an unreferenced reflection span under an active chapter/chapter-range
 * (e.g. `1SA.13-14`) to its tightest BSB verse when evidence is unambiguous.
 *
 * Returns a specific verse ref (e.g. `1SA.14.6`, `1SA.14.52`) or `null` to keep the chapter/range ref.
 */
export function groundSpanOfflineToBsbVerse(
  spanText: string,
  activeRef: string,
  allVerses: readonly BsbVerse[],
  prevContext?: { readonly ref: string; readonly sameParagraph: boolean } | null,
): string | null {
  const scope = filterVersesForActiveRef(activeRef, allVerses);
  if (scope.length === 0) return null;

  // 1. Explicit ordinal verse cues (`last verse of 14`, `first verse`, `verse 6`)
  const lastChapMatch = /\blast\s+verse\s+(?:of\s+(?:chapter\s+)?)?(\d{1,3})\b/i.exec(spanText);
  if (lastChapMatch) {
    const ch = Number.parseInt(lastChapMatch[1], 10);
    const inCh = scope.filter((v) => v.chapter === ch);
    if (inCh.length > 0) return inCh[inCh.length - 1].ref;
  }
  const firstChapMatch = /\bfirst\s+verse\s+(?:of\s+(?:chapter\s+)?)?(\d{1,3})\b/i.exec(spanText);
  if (firstChapMatch) {
    const ch = Number.parseInt(firstChapMatch[1], 10);
    const inCh = scope.filter((v) => v.chapter === ch);
    if (inCh.length > 0) return inCh[0].ref;
  }
  const explicitVerseMatch = /\b(?:verses?|vv?\.?)\s+(\d{1,3})(?:\s*[-–—]\s*(\d{1,3}))?\b/i.exec(spanText);
  if (explicitVerseMatch) {
    const chaptersInScope = Array.from(new Set(scope.map((v) => v.chapter)));
    if (chaptersInScope.length === 1) {
      const v1 = Number.parseInt(explicitVerseMatch[1], 10);
      const v2 = explicitVerseMatch[2] ? Number.parseInt(explicitVerseMatch[2], 10) : null;
      const found1 = scope.find((v) => v.verse === v1);
      if (found1) {
        if (v2 && v2 > v1 && scope.some((v) => v.verse === v2)) {
          return `${found1.book}.${found1.chapter}.${v1}-${v2}`;
        }
        return found1.ref;
      }
    }
  }

  const index = buildVerseIndex(scope);

  // 2. Quoted Scripture matching (highest precision)
  const quotes = extractQuotedSubstrings(spanText);
  if (quotes.length > 0) {
    const qTokens = tokenizeContentWords(quotes.join(" "));
    if (qTokens.length >= 2) {
      const scored = scoreTokensAgainstVerses(qTokens, index);
      const top = scored[0];
      const second = scored[1];
      if (
        top &&
        top.matchedUnique >= 2 &&
        top.score >= 1.25 &&
        (!second || top.score >= second.score * 1.25)
      ) {
        return top.ref;
      }
    }
  }

  // 3. Follow-up reflection / cross-reference allusion right after an exact verse quote/anchor
  if (
    prevContext &&
    /^(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d{1,3}\.\d{1,3}/.test(prevContext.ref) &&
    ((prevContext.sameParagraph && FOLLOW_UP_START_RE.test(spanText.trim())) ||
      EXTERNAL_ALLUSION_RE.test(spanText) ||
      DEPENDENT_LINE_START_RE.test(spanText.trim()))
  ) {
    return prevContext.ref;
  }

  // Never let an external cross-reference allusion or dangling continuation (`And then ... makes me think this even more.`)
  // jump out on its own to a new verse when there is no direct quote or explicit verse cue.
  if (EXTERNAL_ALLUSION_RE.test(spanText) || DEPENDENT_LINE_START_RE.test(spanText.trim())) {
    return null;
  }

  // 4. Conservative distinctive-phrase grounding for concise unquoted reflections
  // (multi-sentence synthesis paragraphs of >= 3 sentences without quotes stay at chapter/range level)
  const sentenceBreaks = (spanText.match(/[.!?](?:\s|$)/g) ?? []).length;
  const spanTokens = tokenizeContentWords(spanText);
  if (sentenceBreaks <= 2 && spanTokens.length >= 2) {
    const scored = scoreTokensAgainstVerses(spanTokens, index);
    const top = scored[0];
    const second = scored[1];
    const margin = second && second.score > 0 ? top.score / second.score : 99;
    // Require at least 2 matched content terms, at least 1 distinctive non-entity/non-kinship event term
    // (normalized idf >= 0.55), and clear separation from runner-up so broad summaries stay at chapter/range level.
    if (
      top &&
      top.matchedUnique >= 2 &&
      top.maxEventIdf >= 0.55 &&
      top.score >= 1.25 &&
      margin >= 1.22
    ) {
      return top.ref;
    }
  }

  return null;
}
