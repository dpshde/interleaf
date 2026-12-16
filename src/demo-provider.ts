import corpusSeed from "./data/corpus-seed.json";
import {
  expandRefToVerses,
  parseRef,
  type ChapterBlock,
  type StrongsEntry,
  type VerseEntry,
} from "./core/bible";
import {
  type PericopeSection,
  type StudyProvider,
  type SuggestedEntity,
  type SuggestedXref,
} from "./core/provider";
import { engMaxVerse } from "./core/v11n-eng";

type CompactVerseTuple = readonly [string, string, (readonly string[])?, (readonly string[])?];

interface SeedCorpus {
  readonly loadedChapters: readonly string[];
  readonly strongsLexicon: readonly StrongsEntry[];
  readonly chapterLayout: Record<string, ChapterBlock[]>;
  readonly verses: readonly CompactVerseTuple[];
}

interface RouteBibleSuggestionBundle {
  readonly xrefs: Record<string, ReadonlyArray<readonly [string, number]>>;
  readonly complements: Record<string, string>;
  readonly sections: Record<string, ReadonlyArray<readonly [string, string]>>;
  readonly keyVerses: Record<string, string>;
  readonly canonicalTopics: readonly string[];
  readonly verseTopics: Record<string, readonly string[]>;
  readonly entities: ReadonlyArray<readonly [string, string, string, number]>;
  readonly readingPlans: readonly string[];
}

const SEED = corpusSeed as unknown as SeedCorpus;

export const STRONGS_LEXICON: readonly StrongsEntry[] = SEED.strongsLexicon;
export const STRONGS_BY_CODE: ReadonlyMap<string, StrongsEntry> = new Map(
  STRONGS_LEXICON.map((s) => [s.code, s]),
);

export const LOADED_CHAPTERS: readonly string[] = SEED.loadedChapters;

const versesList: VerseEntry[] = [];
export const CORPUS_VERSES: readonly VerseEntry[] = versesList;
const verseByRef = new Map<string, VerseEntry>();
export const VERSE_BY_REF: ReadonlyMap<string, VerseEntry> = verseByRef;
const chapterLayout: Record<string, ChapterBlock[]> = { ...SEED.chapterLayout };
const hydratedChapters = new Set<string>();

let providerRevision = 1;
let fullBsbLoaded = false;
let kjvLoaded = false;
let suggestionsLoaded = false;
let fullBsbPromise: Promise<boolean> | null = null;
let kjvPromise: Promise<boolean> | null = null;
let suggestionsPromise: Promise<boolean> | null = null;

let rbBundle: RouteBibleSuggestionBundle | null = null;
let rbEntities: SuggestedEntity[] = [];
let rbReadingPlans: string[] = [];
let rbCanonicalTopics: string[] = [];

function hydrateTuple(t: CompactVerseTuple, kjvText?: string): void {
  const [ref, bsb, entities, strongs] = t;
  if (verseByRef.has(ref)) return;
  const parts = ref.split(".");
  const book = parts[0];
  const chapter = Number(parts[1]);
  const verse = Number(parts[2]);
  const entry: VerseEntry = {
    ref,
    book,
    chapter,
    verse,
    text: { BSB: bsb, KJV: kjvText ?? bsb },
    entities: entities ?? [],
    strongs: strongs ?? [],
  };
  versesList.push(entry);
  verseByRef.set(ref, entry);
  hydratedChapters.add(`${book}.${chapter}`);
}

function hydrateRbBundle(bundle: RouteBibleSuggestionBundle): void {
  rbBundle = bundle;
  rbEntities = bundle.entities.map(([name, kind, description, verses]) => ({
    name,
    kind,
    description,
    verses,
  }));
  rbReadingPlans = [...bundle.readingPlans];
  rbCanonicalTopics = [...bundle.canonicalTopics];
  suggestionsLoaded = true;
}

// Hydrate initial seed (Romans 8 BSB — 8.4 KB raw / 3.1 KB gz) synchronously for instant first paint
for (const t of SEED.verses) {
  hydrateTuple(t);
}

const isBrowserRuntime = typeof window !== "undefined" && typeof document !== "undefined";

/**
 * Hydrates full corpus + route.bible suggestions from local disk in Node/Bun CLI & test runs
 * without bundling the 407 KB raw JSON datasets into the browser JS payload.
 */
export async function hydrateDemoProviderFromDisk(): Promise<void> {
  if (isBrowserRuntime) return;
  const fsSpec = "node:" + "fs";
  const fsMod = (await import(/* @vite-ignore */ fsSpec)) as {
    readFileSync: (p: URL, enc: "utf8") => string;
    existsSync: (p: URL) => boolean;
  };
  const dataPrefix = "./data/";
  const fullUrl = new URL(`${dataPrefix}corpus.json`, import.meta.url);
  if (fsMod.existsSync(fullUrl)) {
    const full = JSON.parse(fsMod.readFileSync(fullUrl, "utf8")) as {
      verses: VerseEntry[];
      chapterLayout?: Record<string, ChapterBlock[]>;
    };
    versesList.length = 0;
    verseByRef.clear();
    for (const v of full.verses) {
      versesList.push(v);
      verseByRef.set(v.ref, v);
      hydratedChapters.add(`${v.book}.${v.chapter}`);
    }
    if (full.chapterLayout) Object.assign(chapterLayout, full.chapterLayout);
    fullBsbLoaded = true;
    kjvLoaded = true;
  }
  const rbUrl = new URL(`${dataPrefix}route-bible-suggestions.json`, import.meta.url);
  if (fsMod.existsSync(rbUrl)) {
    hydrateRbBundle(JSON.parse(fsMod.readFileSync(rbUrl, "utf8")) as RouteBibleSuggestionBundle);
  }
  providerRevision++;
}

export function getProviderRevision(): number {
  return providerRevision;
}

export function isChapterHydrated(chapterRef: string): boolean {
  return hydratedChapters.has(chapterRef);
}

export function isFullBsbLoaded(): boolean {
  return fullBsbLoaded;
}

export function isKjvLoaded(): boolean {
  return kjvLoaded;
}

export function isSuggestionsLoaded(): boolean {
  return suggestionsLoaded;
}

export function loadFullBsbCorpus(): Promise<boolean> {
  if (fullBsbLoaded || !isBrowserRuntime) return Promise.resolve(false);
  if (fullBsbPromise) return fullBsbPromise;
  fullBsbPromise = fetch("/data/corpus-bsb.json")
    .then((r) => (r.ok ? (r.json() as Promise<{ chapterLayout?: Record<string, ChapterBlock[]>; verses: CompactVerseTuple[] }>) : null))
    .then((data) => {
      if (!data) return false;
      if (data.chapterLayout) Object.assign(chapterLayout, data.chapterLayout);
      for (const t of data.verses) hydrateTuple(t);
      fullBsbLoaded = true;
      providerRevision++;
      return true;
    })
    .catch(() => {
      fullBsbPromise = null;
      return false;
    });
  return fullBsbPromise;
}

export function loadKjvTranslation(): Promise<boolean> {
  if (kjvLoaded || !isBrowserRuntime) return Promise.resolve(false);
  if (kjvPromise) return kjvPromise;
  kjvPromise = Promise.all([
    loadFullBsbCorpus(),
    fetch("/data/corpus-kjv.json").then((r) => (r.ok ? (r.json() as Promise<Record<string, string>>) : null)),
  ])
    .then(([, kjvMap]) => {
      if (!kjvMap) return false;
      for (const v of versesList) {
        const kjv = kjvMap[v.ref];
        if (kjv) (v.text as { BSB: string; KJV: string }).KJV = kjv;
      }
      kjvLoaded = true;
      providerRevision++;
      return true;
    })
    .catch(() => {
      kjvPromise = null;
      return false;
    });
  return kjvPromise;
}

export function loadRouteBibleSuggestions(): Promise<boolean> {
  if (suggestionsLoaded || !isBrowserRuntime) return Promise.resolve(false);
  if (suggestionsPromise) return suggestionsPromise;
  suggestionsPromise = fetch("/data/rb-suggestions.json")
    .then((r) => (r.ok ? (r.json() as Promise<RouteBibleSuggestionBundle>) : null))
    .then((bundle) => {
      if (!bundle) return false;
      hydrateRbBundle(bundle);
      providerRevision++;
      return true;
    })
    .catch(() => {
      suggestionsPromise = null;
      return false;
    });
  return suggestionsPromise;
}

function suggestXrefsForRef(ref: string): readonly SuggestedXref[] {
  if (!rbBundle) return [];
  const parsed = parseRef(ref);
  if (!parsed) return [];

  if (parsed.chapter !== null && parsed.verseStart === null) {
    const chapKey = `${parsed.book}.${parsed.chapter}`;
    const out: SuggestedXref[] = [];
    const seen = new Set<string>();
    const echo = rbBundle.complements[chapKey];
    if (echo) {
      seen.add(echo);
      out.push({ ref: echo, source: "OT/NT echo" });
    }
    const keyV = rbBundle.keyVerses[chapKey];
    if (keyV && rbBundle.xrefs[keyV]) {
      for (const [to, votes] of rbBundle.xrefs[keyV]) {
        if (seen.has(to)) continue;
        seen.add(to);
        out.push({ ref: to, votes, source: "TSK" });
        if (out.length >= 8) break;
      }
    }
    return out;
  }

  const direct = rbBundle.xrefs[parsed.canonical];
  if (direct) {
    return direct.map(([to, votes]) => ({ ref: to, votes, source: "TSK" }));
  }
  const covered = expandRefToVerses(parsed.canonical);
  const coveredSet = new Set(covered);
  const scoreByTarget = new Map<string, number>();
  for (const vr of covered.slice(0, 12)) {
    const rows = rbBundle.xrefs[vr];
    if (!rows) continue;
    for (const [to, votes] of rows) {
      if (coveredSet.has(to)) continue;
      scoreByTarget.set(to, Math.max(scoreByTarget.get(to) ?? 0, votes));
    }
  }
  return Array.from(scoreByTarget.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([to, votes]) => ({ ref: to, votes, source: "TSK" }));
}

function suggestTopicsForRef(ref: string): readonly string[] {
  if (!rbBundle) return [];
  const parsed = parseRef(ref);
  if (!parsed) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  const addAll = (tags?: readonly string[]) => {
    if (!tags) return;
    for (const t of tags) {
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
  };
  addAll(rbBundle.verseTopics[parsed.canonical]);
  if (parsed.chapter !== null && parsed.verseStart !== null) {
    for (const vr of expandRefToVerses(parsed.canonical).slice(0, 8)) {
      addAll(rbBundle.verseTopics[vr]);
    }
  }
  if (parsed.chapter !== null) {
    addAll(rbBundle.verseTopics[`${parsed.book}.${parsed.chapter}`]);
  }
  return out.slice(0, 8);
}

function sectionsForChapter(chapterRef: string): readonly PericopeSection[] {
  const rows = rbBundle?.sections[chapterRef];
  if (!rows) return [];
  return rows.map(([ref, title]) => ({ ref, title }));
}

export function versesInChapter(chapterRef: string): readonly VerseEntry[] {
  const [book, chStr] = chapterRef.split(".");
  const ch = Number(chStr);
  return versesList.filter((v) => v.book === book && v.chapter === ch);
}

export function layoutForChapter(chapterRef: string): readonly ChapterBlock[] {
  const blocks = chapterLayout[chapterRef];
  if (blocks && blocks.length > 0) return blocks;
  return [{ kind: "para", poetry: false, verses: versesInChapter(chapterRef).map((v) => v.ref) }];
}

export function nextLoadedChapter(chapterRef: string): string | null {
  const idx = LOADED_CHAPTERS.indexOf(chapterRef);
  if (idx === -1 || idx + 1 >= LOADED_CHAPTERS.length) return null;
  return LOADED_CHAPTERS[idx + 1];
}

export function prevLoadedChapter(chapterRef: string): string | null {
  const idx = LOADED_CHAPTERS.indexOf(chapterRef);
  if (idx <= 0) return null;
  return LOADED_CHAPTERS[idx - 1];
}

export const demoStudyProvider: StudyProvider = {
  get verses() {
    return versesList;
  },
  loadedChapters: LOADED_CHAPTERS,
  strongsLexicon: STRONGS_LEXICON,
  getVerse: (ref) => verseByRef.get(ref),
  lookupStrongs: (code) => STRONGS_BY_CODE.get(code.toUpperCase()),
  chapterVerseCount: (book, chapter) => engMaxVerse(book, chapter) ?? 176,
  suggestXrefs: suggestXrefsForRef,
  suggestTopicsForRef,
  get canonicalTopics() {
    return rbCanonicalTopics;
  },
  sectionsForChapter,
  keyVerseForChapter: (chap) => rbBundle?.keyVerses[chap],
  chapterEcho: (chap) => rbBundle?.complements[chap],
  get entities() {
    return rbEntities;
  },
  get readingPlans() {
    return rbReadingPlans;
  },
};
