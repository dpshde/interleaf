import corpusSeed from "./data/corpus-seed.json";
import {
  BOOK_BY_CODE,
  PROTESTANT_BOOKS,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  type ChapterBlock,
  type StrongsEntry,
  type VerseEntry,
} from "./core/bible";
import {
  type ChapterNoteStarter,
  type PericopeSection,
  type StudyProvider,
  type SuggestedEntity,
  type SuggestedXref,
} from "./core/provider";
import {
  engMaxVerse,
  ensureWasmCorpusSynced,
  initFullInterleafWasm,
  isWasmSearchPackLoaded,
  loadWasmExtractPackBytes,
  loadWasmSearchPackBytes,
} from "./core/wasm-bridge";
import {
  canUseSearchWorker,
  isSearchWorkerReady,
  startSearchWorker,
  syncSearchWorkerCorpus,
} from "./core/search-client";
import { decodeIlpackRaw, type DecodedIlpack } from "./core/ilpack";

type CompactVerseTuple = readonly [string, string, (readonly string[])?, (readonly string[])?];
type CompactFullTuple = readonly [string, string, string, (readonly string[])?, (readonly string[])?];
type ChapterHeadingList = ReadonlyArray<readonly [number, string]>;

interface SeedCorpus {
  readonly corpusVersion?: string;
  readonly loadedChapters?: readonly string[];
  readonly strongsLexicon: readonly StrongsEntry[];
  readonly strongsWords?: Record<string, ReadonlyArray<readonly [string, string]>>;
  readonly chapterLayout: Record<string, ChapterBlock[]>;
  readonly verses: readonly CompactVerseTuple[];
}

type StrongsLexiconTuple = readonly [string, string, string, string, string?, string?];

interface StrongsLexiconBundle {
  readonly lexicon: ReadonlyArray<StrongsLexiconTuple>;
}

interface StrongsAlignBundle {
  readonly lexicon?: ReadonlyArray<StrongsLexiconTuple>;
  readonly verses: Record<string, ReadonlyArray<readonly [string, string]>>;
}

interface BsbShardPayload {
  readonly chapterLayout?: Record<string, ChapterBlock[]>;
  readonly chapterHeadings?: Record<string, ChapterHeadingList>;
  readonly verses: readonly CompactVerseTuple[];
}

interface RouteBibleSuggestionBundle {
  readonly xrefs: Record<string, ReadonlyArray<readonly [string, number]>>;
  readonly complements: Record<string, string>;
  readonly crossTestament?: Record<string, readonly string[]>;
  readonly sections: Record<string, ReadonlyArray<readonly [string, string]>>;
  readonly keyVerses: Record<string, string>;
  readonly canonicalTopics: readonly string[];
  readonly verseTopics: Record<string, readonly string[]>;
  readonly entities: ReadonlyArray<readonly [string, string, string, number]>;
  readonly readingPlans: readonly string[];
}

const SEED = corpusSeed as unknown as SeedCorpus;
const CORPUS_VERSION = SEED.corpusVersion ?? "v2";

const strongsList: StrongsEntry[] = [...SEED.strongsLexicon];
const strongsByCode = new Map<string, StrongsEntry>(
  strongsList.map((s) => [s.code.toUpperCase(), s]),
);
const strongsWordsByRef = new Map<string, ReadonlyArray<readonly [string, string]>>(
  Object.entries(SEED.strongsWords ?? {}),
);
let lazyIlpackStrongsResolver: ((ref: string) => ReadonlyArray<readonly [string, string]> | undefined) | null = null;

export const STRONGS_LEXICON: readonly StrongsEntry[] = strongsList;
export const STRONGS_BY_CODE: ReadonlyMap<string, StrongsEntry> = strongsByCode;

function hydrateStrongsEntries(entries: readonly StrongsEntry[]): void {
  for (const incoming of entries) {
    const up = incoming.code.toUpperCase();
    const definition = incoming.definition && incoming.definition.trim() ? incoming.definition : undefined;
    const derivation = incoming.derivation && incoming.derivation.trim() ? incoming.derivation : undefined;
    const existing = strongsByCode.get(up);
    if (!existing) {
      const entry: StrongsEntry = {
        code: up,
        lemma: incoming.lemma,
        translit: incoming.translit,
        gloss: incoming.gloss,
        ...(definition ? { definition } : {}),
        ...(derivation ? { derivation } : {}),
      };
      strongsByCode.set(up, entry);
      strongsList.push(entry);
    } else if ((!existing.definition && definition) || (!existing.derivation && derivation)) {
      const merged: StrongsEntry = {
        ...existing,
        ...(definition && !existing.definition ? { definition } : {}),
        ...(derivation && !existing.derivation ? { derivation } : {}),
      };
      strongsByCode.set(up, merged);
      const idx = strongsList.indexOf(existing);
      if (idx !== -1) strongsList[idx] = merged;
    }
  }
}

function hydrateStrongsLexiconRows(
  rows: ReadonlyArray<StrongsLexiconTuple>,
): void {
  for (const row of rows) {
    const [code, lemma, translit, gloss, rawDef, rawDeriv] = row;
    const up = code.toUpperCase();
    const definition = rawDef && rawDef.trim() ? rawDef : undefined;
    const derivation = rawDeriv && rawDeriv.trim() ? rawDeriv : undefined;
    const existing = strongsByCode.get(up);
    if (!existing) {
      const entry: StrongsEntry = {
        code: up,
        lemma,
        translit,
        gloss,
        ...(definition ? { definition } : {}),
        ...(derivation ? { derivation } : {}),
      };
      strongsByCode.set(up, entry);
      strongsList.push(entry);
    } else if ((!existing.definition && definition) || (!existing.derivation && derivation)) {
      const merged: StrongsEntry = {
        ...existing,
        ...(definition && !existing.definition ? { definition } : {}),
        ...(derivation && !existing.derivation ? { derivation } : {}),
      };
      strongsByCode.set(up, merged);
      const idx = strongsList.indexOf(existing);
      if (idx !== -1) strongsList[idx] = merged;
    }
  }
}

function hydrateStrongsVerses(
  verses: Record<string, ReadonlyArray<readonly [string, string]>>,
): void {
  for (const ref in verses) {
    strongsWordsByRef.set(ref, verses[ref]);
  }
}

function hydrateStrongsAlign(bundle: StrongsAlignBundle): void {
  if (bundle.lexicon) hydrateStrongsLexiconRows(bundle.lexicon);
  hydrateStrongsVerses(bundle.verses);
}

// Full 66-book Protestant canon (1,189 chapters) currently shipped in the BSB/KJV web reader
export const LOADED_CHAPTERS: readonly string[] = PROTESTANT_BOOKS.flatMap((b) =>
  Array.from({ length: b.chapters }, (_, i) => `${b.code}.${i + 1}`),
);
export const LOADED_CHAPTER_SET: ReadonlySet<string> = new Set(LOADED_CHAPTERS);
const LOADED_CHAPTER_INDEX: ReadonlyMap<string, number> = new Map(
  LOADED_CHAPTERS.map((ch, idx) => [ch, idx]),
);

const versesList: VerseEntry[] = [];
const verseByRef = new Map<string, VerseEntry>();
export const VERSE_BY_REF: ReadonlyMap<string, VerseEntry> = verseByRef;
const versesByChapter = new Map<string, VerseEntry[]>();
const chapterLayout: Record<string, ChapterBlock[]> = { ...SEED.chapterLayout };
const chapterHeadings: Record<string, ChapterHeadingList> = {};
const generatedLayoutCache = new Map<string, ChapterBlock[]>();
const hydratedChapters = new Set<string>();
const loadedBsbBooks = new Set<string>();
const loadedKjvBooks = new Set<string>();
const loadedStrongsBooks = new Set<string>();
const pendingBsbBookPromises = new Map<string, Promise<boolean>>();

const POETRY_BOOKS = new Set(["PSA", "PRO", "SNG", "LAM"]);

let providerRevision = 1;
let fullPackLoaded = false;
let fullBsbLoaded = false;
let kjvLoaded = false;
let strongsLexiconLoaded = false;
let suggestionsLoaded = false;
let fullPackPromise: Promise<boolean> | null = null;
let suggestionsPromise: Promise<boolean> | null = null;

let rbBundle: RouteBibleSuggestionBundle | null = null;
let lazyIlpackXrefsResolver:
  | ((ref: string) => ReadonlyArray<readonly [string, number]> | undefined)
  | null = null;
let diskFullXrefs: Record<string, ReadonlyArray<readonly [string, number]>> | null = null;
let rbEntities: SuggestedEntity[] = [];
let rbReadingPlans: string[] = [];
let rbCanonicalTopics: string[] = [];

function indexVerseEntry(entry: VerseEntry): void {
  versesList.push(entry);
  verseByRef.set(entry.ref, entry);
  const chapKey = `${entry.book}.${entry.chapter}`;
  let list = versesByChapter.get(chapKey);
  if (!list) {
    list = [];
    versesByChapter.set(chapKey, list);
  }
  list.push(entry);
  if (list.length > 1 && list[list.length - 2].verse > entry.verse) {
    list.sort((a, b) => a.verse - b.verse);
  }
  hydratedChapters.add(chapKey);
  generatedLayoutCache.delete(chapKey);
}

function hydrateTuple(t: CompactVerseTuple, kjvText?: string): void {
  const [ref, bsb, entities, strongs] = t;
  if (verseByRef.has(ref)) return;
  const parts = ref.split(".");
  const book = parts[0];
  const chapter = Number(parts[1]);
  const verse = Number(parts[2]);
  indexVerseEntry({
    ref,
    book,
    chapter,
    verse,
    text: { BSB: bsb, KJV: kjvText ?? bsb },
    entities: entities ?? [],
    strongs: strongs ?? [],
  });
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

// Hydrate initial seed (Romans 8 BSB — ~8.4 KB raw / 3.1 KB gz) synchronously for instant first paint
for (const t of SEED.verses) {
  hydrateTuple(t);
}

const isBrowserRuntime = typeof window !== "undefined" && typeof document !== "undefined";

/**
 * Hydrates full corpus + route.bible suggestions from local disk in Node/Bun CLI & test runs
 * without bundling the JSON datasets into the browser JS payload.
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
      verses: ReadonlyArray<VerseEntry | CompactFullTuple>;
      chapterLayout?: Record<string, ChapterBlock[]>;
      chapterHeadings?: Record<string, ChapterHeadingList>;
    };
    versesList.length = 0;
    verseByRef.clear();
    versesByChapter.clear();
    generatedLayoutCache.clear();
    for (const v of full.verses) {
      if (Array.isArray(v)) {
        const [ref, bsb, kjv, entities, strongs] = v;
        const parts = ref.split(".");
        indexVerseEntry({
          ref,
          book: parts[0],
          chapter: Number(parts[1]),
          verse: Number(parts[2]),
          text: { BSB: bsb, KJV: kjv },
          entities: entities ?? [],
          strongs: strongs ?? [],
        });
      } else {
        indexVerseEntry(v as VerseEntry);
      }
    }
    if (full.chapterLayout) Object.assign(chapterLayout, full.chapterLayout);
    if (full.chapterHeadings) Object.assign(chapterHeadings, full.chapterHeadings);
    for (const b of PROTESTANT_BOOKS) {
      loadedBsbBooks.add(b.code);
      loadedKjvBooks.add(b.code);
    }
    fullBsbLoaded = true;
    kjvLoaded = true;
  }
  const rbUrl = new URL(`${dataPrefix}route-bible-suggestions.json`, import.meta.url);
  if (fsMod.existsSync(rbUrl)) {
    hydrateRbBundle(JSON.parse(fsMod.readFileSync(rbUrl, "utf8")) as RouteBibleSuggestionBundle);
  }
  const tskUrl = new URL(`${dataPrefix}xrefs-tsk.tsv.gz`, import.meta.url);
  if (fsMod.existsSync(tskUrl)) {
    const zlibSpec = "node:" + "zlib";
    const [fsRaw, zlibMod] = await Promise.all([
      import(/* @vite-ignore */ fsSpec) as Promise<{ readFileSync: (p: URL) => Uint8Array }>,
      import(/* @vite-ignore */ zlibSpec) as Promise<{ gunzipSync: (buf: Uint8Array) => Uint8Array }>,
    ]);
    const text = new TextDecoder("utf-8").decode(zlibMod.gunzipSync(fsRaw.readFileSync(tskUrl)));
    const fullMap: Record<string, ReadonlyArray<readonly [string, number]>> = {};
    for (const line of text.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab <= 0) continue;
      const fromRef = line.slice(0, tab);
      const rest = line.slice(tab + 1).trim();
      if (!rest) continue;
      const rows: Array<readonly [string, number]> = [];
      for (const part of rest.split(",")) {
        const col = part.lastIndexOf(":");
        if (col <= 0) continue;
        rows.push([part.slice(0, col), Number(part.slice(col + 1)) || 0]);
      }
      if (rows.length > 0) fullMap[fromRef] = rows;
    }
    diskFullXrefs = fullMap;
  }
  const lexUrl = new URL(`${dataPrefix}strongs-lexicon.json`, import.meta.url);
  if (fsMod.existsSync(lexUrl)) {
    const lexBundle = JSON.parse(fsMod.readFileSync(lexUrl, "utf8")) as StrongsLexiconBundle;
    hydrateStrongsLexiconRows(lexBundle.lexicon);
    strongsLexiconLoaded = true;
  }
  const saUrl = new URL(`${dataPrefix}strongs-align.json`, import.meta.url);
  if (fsMod.existsSync(saUrl)) {
    hydrateStrongsAlign(JSON.parse(fsMod.readFileSync(saUrl, "utf8")) as StrongsAlignBundle);
    strongsLexiconLoaded = true;
    for (const b of PROTESTANT_BOOKS) loadedStrongsBooks.add(b.code);
  }
  providerRevision++;
}

export function getProviderRevision(): number {
  return providerRevision;
}

export function isChapterHydrated(chapterRef: string): boolean {
  return hydratedChapters.has(chapterRef);
}

export function isBookBsbLoaded(book: string): boolean {
  return loadedBsbBooks.has(book);
}

export function isBookKjvLoaded(book: string): boolean {
  return loadedKjvBooks.has(book);
}

export function isBookStrongsLoaded(book: string): boolean {
  return loadedStrongsBooks.has(book);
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

export function isSearchPackLoaded(): boolean {
  return searchPackLoaded || isSearchWorkerReady() || isWasmSearchPackLoaded();
}

function hydrateFromIlpack(pack: DecodedIlpack): void {
  let lastBook = "";
  let lastChapter = -1;
  let lastChapList: VerseEntry[] | null = null;
  for (let i = 0; i < pack.verses.length; i++) {
    const v = pack.verses[i];
    const existing = verseByRef.get(v.ref);
    if (existing) {
      (existing.text as { BSB: string; KJV: string }).KJV = v.text.KJV;
    } else {
      versesList.push(v);
      verseByRef.set(v.ref, v);
      if (v.book !== lastBook || v.chapter !== lastChapter || lastChapList === null) {
        lastBook = v.book;
        lastChapter = v.chapter;
        const chapKey = `${v.book}.${v.chapter}`;
        let list = versesByChapter.get(chapKey);
        if (!list) {
          list = [];
          versesByChapter.set(chapKey, list);
        }
        lastChapList = list;
        hydratedChapters.add(chapKey);
        generatedLayoutCache.delete(chapKey);
      }
      lastChapList.push(v);
      if (lastChapList.length > 1 && lastChapList[lastChapList.length - 2].verse > v.verse) {
        lastChapList.sort((a, b) => a.verse - b.verse);
      }
    }
  }
  Object.assign(chapterLayout, pack.chapterLayout);
  Object.assign(chapterHeadings, pack.chapterHeadings);
  hydrateStrongsEntries(pack.lexicon);
  if (pack.resolveStrongsWords) {
    lazyIlpackStrongsResolver = pack.resolveStrongsWords;
  } else {
    hydrateStrongsVerses(pack.strongsWords);
  }
  if (pack.resolveXrefs) {
    lazyIlpackXrefsResolver = pack.resolveXrefs;
  } else if (Object.keys(pack.xrefs).length > 0) {
    const eagerXrefs = pack.xrefs;
    lazyIlpackXrefsResolver = (ref) => eagerXrefs[ref];
  }
  if (!rbBundle) {
    // Provide xrefs, OT/NT echoes, cross-testament echoes, and key verses immediately from ILPK;
    // keep `suggestionsLoaded = false` so `loadRouteBibleSuggestions()` still fills topics/entities/sections.
    rbBundle = {
      xrefs: pack.xrefs,
      complements: pack.complements,
      crossTestament: pack.crossTestament,
      keyVerses: pack.keyVerses,
      sections: {},
      canonicalTopics: [],
      verseTopics: {},
      entities: [],
      readingPlans: [],
    };
  }
  for (const b of PROTESTANT_BOOKS) {
    if (hydratedChapters.has(`${b.code}.1`) && hydratedChapters.has(`${b.code}.${b.chapters}`)) {
      loadedBsbBooks.add(b.code);
      loadedKjvBooks.add(b.code);
      loadedStrongsBooks.add(b.code);
    }
  }
  fullBsbLoaded = loadedBsbBooks.size >= PROTESTANT_BOOKS.length;
  kjvLoaded = loadedKjvBooks.size >= PROTESTANT_BOOKS.length;
  strongsLexiconLoaded = pack.lexicon.length > 0;
  fullPackLoaded = pack.isFull && fullBsbLoaded;
  providerRevision++;
}

/**
 * Loads the complete 66-book corpus (BSB + KJV + Strong's lexicon + 263,853 word alignments
 * + chapter layouts + headings) in one native Brotli-11 `ILPK` binary request (~3.12 MiB wire).
 */
function loadFullCorpusPack(): Promise<boolean> {
  if (fullPackLoaded || !isBrowserRuntime) return Promise.resolve(false);
  if (fullPackPromise) return fullPackPromise;
  fullPackPromise = fetch(`/pack/corpus-web.ilpack?v=${CORPUS_VERSION}`)
    .then((r) => (r.ok ? r.arrayBuffer() : null))
    .then((buf) => {
      if (!buf) return false;
      hydrateFromIlpack(decodeIlpackRaw(new Uint8Array(buf), { lazyStrongsWords: true, lazyXrefs: true }));
      return true;
    })
    .catch(() => {
      fullPackPromise = null;
      return false;
    });
  return fullPackPromise;
}

export function loadStrongsLexicon(): Promise<boolean> {
  if (strongsLexiconLoaded || !isBrowserRuntime) return Promise.resolve(false);
  return loadFullCorpusPack();
}

export function loadBookBsb(book: string): Promise<boolean> {
  if (!isBrowserRuntime) return Promise.resolve(false);
  if (loadedBsbBooks.has(book)) {
    return Promise.resolve(false);
  }
  const existing = pendingBsbBookPromises.get(book);
  if (existing) return existing;
  const p = fetch(`/data/bsb/${book}.json?v=${CORPUS_VERSION}`)
    .then((r) => (r.ok ? (r.json() as Promise<BsbShardPayload>) : null))
    .then((data) => {
      if (!data || !Array.isArray(data.verses) || data.verses.length === 0) {
        return loadFullCorpusPack();
      }
      if (data.chapterLayout) Object.assign(chapterLayout, data.chapterLayout);
      if (data.chapterHeadings) Object.assign(chapterHeadings, data.chapterHeadings);
      for (const t of data.verses) hydrateTuple(t);
      loadedBsbBooks.add(book);
      providerRevision++;
      return true;
    })
    .catch(() => loadFullCorpusPack())
    .finally(() => {
      pendingBsbBookPromises.delete(book);
    });
  pendingBsbBookPromises.set(book, p);
  return p;
}

export function loadBookKjv(book: string): Promise<boolean> {
  if (!isBrowserRuntime || loadedKjvBooks.has(book)) {
    return Promise.resolve(false);
  }
  return loadFullCorpusPack();
}

export function loadFullBsbCorpus(): Promise<boolean> {
  if (fullBsbLoaded && strongsLexiconLoaded) return Promise.resolve(false);
  return loadFullCorpusPack();
}

export function loadKjvTranslation(): Promise<boolean> {
  if (kjvLoaded || !isBrowserRuntime) return Promise.resolve(false);
  return loadFullCorpusPack();
}

let searchPackLoaded = false;
let searchPackPromise: Promise<boolean> | null = null;
let mainThreadSearchReadyPromise: Promise<boolean> | null = null;
const SEARCH_PACK_HASH =
  typeof import.meta !== "undefined" && typeof import.meta.env?.VITE_SEARCH_PACK_HASH === "string"
    ? import.meta.env.VITE_SEARCH_PACK_HASH
    : CORPUS_VERSION;

/**
 * Ensures the main-thread WASM engine has both the full 31k-verse corpus AND
 * `SearchPackV3` loaded for on-demand offline draft conversion / paste grounding.
 */
export function ensureMainThreadSearchReady(): Promise<boolean> {
  if (!isBrowserRuntime) return Promise.resolve(false);
  if (isWasmSearchPackLoaded()) {
    ensureWasmCorpusSynced(versesList);
    return Promise.resolve(true);
  }
  if (mainThreadSearchReadyPromise) return mainThreadSearchReadyPromise;
  const packUrl = `/pack/search-pack.json?v=${SEARCH_PACK_HASH}`;
  mainThreadSearchReadyPromise = (async () => {
    try {
      const [resp, extractResp] = await Promise.all([
        fetch(packUrl),
        fetch("/pack/extract-pack.json").catch(() => null),
        initFullInterleafWasm(),
        loadFullCorpusPack(),
      ]);
      ensureWasmCorpusSynced(versesList);
      if (!resp.ok) {
        mainThreadSearchReadyPromise = null;
        return false;
      }
      const rawBytes = new Uint8Array(await resp.arrayBuffer());
      const res = loadWasmSearchPackBytes(rawBytes);
      if (!res.ok) {
        mainThreadSearchReadyPromise = null;
        return false;
      }
      if (extractResp && extractResp.ok) {
        const extractBytes = new Uint8Array(await extractResp.arrayBuffer());
        loadWasmExtractPackBytes(extractBytes);
      }
      return true;
    } catch {
      mainThreadSearchReadyPromise = null;
      return false;
    }
  })();
  return mainThreadSearchReadyPromise;
}

/**
 * Lazy-loads the 0-ML `v6-Det` single-pack search index (`/pack/search-pack.json`,
 * ~1.11 MB Brotli-11, 0 B on initial page load) into `interleaf-core` Rust WASM.
 * Automatically waits for WASM + full 31,086-verse BSB corpus so verse indices align 1:1.
 */
export function loadSearchPack(): Promise<boolean> {
  if (searchPackLoaded || isSearchWorkerReady() || isWasmSearchPackLoaded() || !isBrowserRuntime) {
    return Promise.resolve(false);
  }
  if (searchPackPromise) return searchPackPromise;
  const packUrl = `/pack/search-pack.json?v=${SEARCH_PACK_HASH}`;
  searchPackPromise = (async () => {
    // Preferred path: run WASM + SearchPackV3 load + ScriptureSearchEngine::build off main thread
    if (canUseSearchWorker()) {
      const workerReadyPromise = startSearchWorker(packUrl);
      await loadFullCorpusPack();
      syncSearchWorkerCorpus(versesList);
      const ok = await workerReadyPromise;
      if (ok) {
        searchPackLoaded = true;
        providerRevision++;
        return true;
      }
      // Fall through to main-thread WASM if Worker failed (e.g. restricted CSP)
    }

    try {
      const [resp] = await Promise.all([
        fetch(packUrl),
        initFullInterleafWasm(),
        loadFullCorpusPack(),
      ]);
      if (!resp.ok) {
        searchPackPromise = null;
        return false;
      }
      const rawBytes = new Uint8Array(await resp.arrayBuffer());
      ensureWasmCorpusSynced(versesList);
      const res = loadWasmSearchPackBytes(rawBytes);
      if (res.ok) {
        searchPackLoaded = true;
        providerRevision++;
        return true;
      }
      searchPackPromise = null;
      return false;
    } catch {
      searchPackPromise = null;
      return false;
    }
  })();
  return searchPackPromise;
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

function lookupVerseXrefs(ref: string): ReadonlyArray<readonly [string, number]> | undefined {
  return lazyIlpackXrefsResolver?.(ref) ?? diskFullXrefs?.[ref] ?? rbBundle?.xrefs[ref];
}

function appendChapterEchoFallbacks(
  chapKey: string,
  out: SuggestedXref[],
  seen: Set<string>,
  coveredSet?: ReadonlySet<string>,
  maxTotal = 16,
): void {
  if (!rbBundle) return;
  const echo = rbBundle.complements[chapKey];
  if (echo && !seen.has(echo) && !coveredSet?.has(echo) && out.length < maxTotal) {
    seen.add(echo);
    out.push({ ref: echo, source: "OT/NT echo" });
  }
  for (const ct of rbBundle.crossTestament?.[chapKey] ?? []) {
    if (out.length >= maxTotal) break;
    if (seen.has(ct) || coveredSet?.has(ct)) continue;
    seen.add(ct);
    out.push({ ref: ct, source: "Cross-testament" });
  }
}

function suggestXrefsForRef(ref: string): readonly SuggestedXref[] {
  if (!rbBundle && !lazyIlpackXrefsResolver && !diskFullXrefs) return [];
  const parsed = parseRef(ref);
  if (!parsed) return [];

  if (parsed.chapter !== null && parsed.verseStart === null) {
    const chapKey = `${parsed.book}.${parsed.chapter}`;
    const out: SuggestedXref[] = [];
    const seen = new Set<string>();
    appendChapterEchoFallbacks(chapKey, out, seen, undefined, 16);
    const keyV = rbBundle?.keyVerses[chapKey];
    const keyRows = keyV ? lookupVerseXrefs(keyV) : undefined;
    if (keyRows) {
      for (const [to, votes] of keyRows) {
        if (seen.has(to)) continue;
        seen.add(to);
        out.push({ ref: to, votes, source: "TSK", verseHits: 1 });
        if (out.length >= 16) break;
      }
    }
    return out;
  }

  const covered = expandRefToVerses(parsed.canonical);
  const coveredSet = new Set(covered);
  const direct = covered.length <= 1 ? lookupVerseXrefs(parsed.canonical) : undefined;
  const out: SuggestedXref[] = [];
  const seen = new Set<string>();

  if (direct && direct.length > 0) {
    for (const [to, votes] of direct) {
      if (coveredSet.has(to) || seen.has(to)) continue;
      seen.add(to);
      out.push({ ref: to, votes, source: "TSK", verseHits: 1 });
    }
  } else {
    const scoreByTarget = new Map<string, { votes: number; hits: number }>();
    for (const vr of covered.slice(0, 16)) {
      const rows = lookupVerseXrefs(vr);
      if (!rows) continue;
      for (const [to, votes] of rows) {
        if (coveredSet.has(to)) continue;
        const prev = scoreByTarget.get(to);
        if (prev) {
          prev.votes = Math.max(prev.votes, votes);
          prev.hits += 1;
        } else {
          scoreByTarget.set(to, { votes, hits: 1 });
        }
      }
    }
    for (const [to, stats] of Array.from(scoreByTarget.entries())
      .sort((a, b) => b[1].hits * 120 + b[1].votes - (a[1].hits * 120 + a[1].votes) || a[0].localeCompare(b[0]))
      .slice(0, 16)) {
      seen.add(to);
      out.push({ ref: to, votes: stats.votes, source: "TSK", verseHits: stats.hits });
    }
  }

  if (parsed.chapter !== null && out.length < 6) {
    appendChapterEchoFallbacks(`${parsed.book}.${parsed.chapter}`, out, seen, coveredSet, 16);
  }
  return out;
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

export function layoutForChapter(chapterRef: string): readonly ChapterBlock[] {
  const curated = chapterLayout[chapterRef];
  if (curated && curated.length > 0) return curated;
  const cached = generatedLayoutCache.get(chapterRef);
  if (cached) return cached;

  const verses = versesByChapter.get(chapterRef);
  if (!verses || verses.length === 0) return [];

  const [book, chStr] = chapterRef.split(".");
  const chNum = Number(chStr);
  const poetry = POETRY_BOOKS.has(book) || (book === "JOB" && chNum >= 3 && chNum <= 41);
  const headings = chapterHeadings[chapterRef] ?? [];
  const headingAtVerse = new Map<number, string[]>();
  for (const [startV, title] of headings) {
    const list = headingAtVerse.get(startV) ?? [];
    list.push(title);
    headingAtVerse.set(startV, list);
  }

  const blocks: ChapterBlock[] = [];
  let para: string[] = [];
  const maxParaLen = poetry ? 6 : 5;
  const flush = () => {
    if (para.length > 0) {
      blocks.push({ kind: "para", poetry, verses: para });
      para = [];
    }
  };

  for (const v of verses) {
    const hs = headingAtVerse.get(v.verse);
    if (hs) {
      flush();
      for (const title of hs) blocks.push({ kind: "heading", text: title });
    }
    para.push(v.ref);
    if (para.length >= maxParaLen) flush();
  }
  flush();

  generatedLayoutCache.set(chapterRef, blocks);
  return blocks;
}

export function nextLoadedChapter(chapterRef: string): string | null {
  const idx = LOADED_CHAPTER_INDEX.get(chapterRef);
  if (idx === undefined || idx + 1 >= LOADED_CHAPTERS.length) return null;
  return LOADED_CHAPTERS[idx + 1];
}

export function prevLoadedChapter(chapterRef: string): string | null {
  const idx = LOADED_CHAPTER_INDEX.get(chapterRef);
  if (idx === undefined || idx <= 0) return null;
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
  strongsWordsForVerse: (ref) => {
    const cached = strongsWordsByRef.get(ref);
    if (cached !== undefined) return cached;
    if (lazyIlpackStrongsResolver) {
      const resolved = lazyIlpackStrongsResolver(ref);
      if (resolved !== undefined) {
        strongsWordsByRef.set(ref, resolved);
        return resolved;
      }
    }
    return [];
  },
  chapterVerseCount: (book, chapter) => engMaxVerse(book, chapter) ?? 176,
  suggestXrefs: suggestXrefsForRef,
  suggestTopicsForRef,
  get canonicalTopics() {
    return rbCanonicalTopics;
  },
  sectionsForChapter,
  keyVerseForChapter: (chap) => rbBundle?.keyVerses[chap],
  chapterEcho: (chap) => rbBundle?.complements[chap],
  crossTestamentForChapter: (chap) => rbBundle?.crossTestament?.[chap] ?? [],
  get entities() {
    return rbEntities;
  },
  get readingPlans() {
    return rbReadingPlans;
  },
};

export function getChapterNoteStarters(chapKey: string): readonly ChapterNoteStarter[] {
  const bookCode = chapKey.split(".")[0] ?? "";
  const bookMeta = BOOK_BY_CODE.get(bookCode);
  const isOT = bookMeta?.testament === "OT";
  const otherTestament = isOT ? "NT" : "OT";
  const out: ChapterNoteStarter[] = [];
  const seenRefs = new Set<string>();

  const keyVerse = rbBundle?.keyVerses[chapKey];
  if (keyVerse) {
    seenRefs.add(keyVerse);
    out.push({
      id: `key:${keyVerse}`,
      kind: "key",
      ref: keyVerse,
      label: humanRefLabel(keyVerse),
      badge: "Key verse",
      prefill: "",
    });
  }

  const echoRef =
    rbBundle?.complements[chapKey] ??
    rbBundle?.crossTestament?.[chapKey]?.find((ref) => !seenRefs.has(ref));
  if (echoRef && !seenRefs.has(echoRef)) {
    seenRefs.add(echoRef);
    out.push({
      id: `echo:${echoRef}`,
      kind: "echo",
      ref: echoRef,
      label: humanRefLabel(echoRef),
      badge: `${otherTestament} echo`,
      prefill: isOT ? `Echoes [[${echoRef}]] — ` : `Rooted in [[${echoRef}]] — `,
    });
  }

  if (out.length === 0) {
    const chapLabel = humanRefLabel(chapKey);
    out.push(
      {
        id: `prompt:theme:${chapKey}`,
        kind: "prompt",
        label: `Key theme`,
        badge: "Overview",
        prefill: `Key theme of ${chapLabel}: `,
      },
      {
        id: `prompt:cross:${chapKey}`,
        kind: "prompt",
        label: `${otherTestament} connection`,
        badge: otherTestament,
        prefill: `${otherTestament} connection in ${chapLabel}: `,
      },
    );
  }

  return out;
}

export interface ChapterComparePair {
  readonly chapterKey: string;
  readonly chapterRef: string;
  readonly anchorRef: string;
  readonly targetRef: string;
  readonly anchorLabel: string;
  readonly targetLabel: string;
  readonly targetRole: string;
  readonly prefill: string;
}

export function getChapterComparePair(chapKey: string): ChapterComparePair | null {
  const starters = getChapterNoteStarters(chapKey);
  const keyStarter = starters.find((s) => s.kind === "key" && s.ref);
  const echoStarter = starters.find((s) => (s.kind === "echo" || s.kind === "cross") && s.ref);
  if (!echoStarter?.ref) return null;
  const anchorRef = keyStarter?.ref ?? chapKey;
  return {
    chapterKey: chapKey,
    chapterRef: chapKey,
    anchorRef,
    targetRef: echoStarter.ref,
    anchorLabel: humanRefLabel(anchorRef),
    targetLabel: humanRefLabel(echoStarter.ref),
    targetRole: echoStarter.badge,
    prefill: echoStarter.prefill,
  };
}
