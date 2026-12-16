import corpusJson from "./data/corpus.json";
import rbSuggestions from "./data/route-bible-suggestions.json";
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

const RB = rbSuggestions as unknown as RouteBibleSuggestionBundle;

export const STRONGS_LEXICON: readonly StrongsEntry[] = corpusJson.strongsLexicon;
export const STRONGS_BY_CODE: ReadonlyMap<string, StrongsEntry> = new Map(
  STRONGS_LEXICON.map((s) => [s.code, s]),
);

export const CORPUS_VERSES: readonly VerseEntry[] = corpusJson.verses as VerseEntry[];
export const VERSE_BY_REF: ReadonlyMap<string, VerseEntry> = new Map(
  CORPUS_VERSES.map((v) => [v.ref, v]),
);

export const LOADED_CHAPTERS: readonly string[] = Array.from(
  new Set(CORPUS_VERSES.map((v) => `${v.book}.${v.chapter}`)),
);

const CHAPTER_LAYOUT = (corpusJson as unknown as { chapterLayout?: Record<string, ChapterBlock[]> })
  .chapterLayout ?? {};

export const RB_ENTITIES: readonly SuggestedEntity[] = RB.entities.map(
  ([name, kind, description, verses]) => ({ name, kind, description, verses }),
);

export const RB_READING_PLANS: readonly string[] = RB.readingPlans;
export const RB_CANONICAL_TOPICS: readonly string[] = RB.canonicalTopics;

function suggestXrefsForRef(ref: string): readonly SuggestedXref[] {
  const parsed = parseRef(ref);
  if (!parsed) return [];

  // Chapter-level anchor: lead with canonical OT/NT echo, then key verse xrefs
  if (parsed.chapter !== null && parsed.verseStart === null) {
    const chapKey = `${parsed.book}.${parsed.chapter}`;
    const out: SuggestedXref[] = [];
    const seen = new Set<string>();
    const echo = RB.complements[chapKey];
    if (echo) {
      seen.add(echo);
      out.push({ ref: echo, source: "OT/NT echo" });
    }
    const keyV = RB.keyVerses[chapKey];
    if (keyV && RB.xrefs[keyV]) {
      for (const [to, votes] of RB.xrefs[keyV]) {
        if (seen.has(to)) continue;
        seen.add(to);
        out.push({ ref: to, votes, source: "TSK" });
        if (out.length >= 8) break;
      }
    }
    return out;
  }

  // Single verse or verse range: merge voted OpenBible/TSK xrefs across covered verses
  const direct = RB.xrefs[parsed.canonical];
  if (direct) {
    return direct.map(([to, votes]) => ({ ref: to, votes, source: "TSK" }));
  }
  const covered = expandRefToVerses(parsed.canonical);
  const coveredSet = new Set(covered);
  const scoreByTarget = new Map<string, number>();
  for (const vr of covered.slice(0, 12)) {
    const rows = RB.xrefs[vr];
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
  addAll(RB.verseTopics[parsed.canonical]);
  if (parsed.chapter !== null && parsed.verseStart !== null) {
    for (const vr of expandRefToVerses(parsed.canonical).slice(0, 8)) {
      addAll(RB.verseTopics[vr]);
    }
  }
  if (parsed.chapter !== null) {
    addAll(RB.verseTopics[`${parsed.book}.${parsed.chapter}`]);
  }
  return out.slice(0, 8);
}

function sectionsForChapter(chapterRef: string): readonly PericopeSection[] {
  const rows = RB.sections[chapterRef];
  if (!rows) return [];
  return rows.map(([ref, title]) => ({ ref, title }));
}

export function versesInChapter(chapterRef: string): readonly VerseEntry[] {
  const [book, chStr] = chapterRef.split(".");
  const ch = Number(chStr);
  return CORPUS_VERSES.filter((v) => v.book === book && v.chapter === ch);
}

export function layoutForChapter(chapterRef: string): readonly ChapterBlock[] {
  const blocks = CHAPTER_LAYOUT[chapterRef];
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
  verses: CORPUS_VERSES,
  loadedChapters: LOADED_CHAPTERS,
  strongsLexicon: STRONGS_LEXICON,
  getVerse: (ref) => VERSE_BY_REF.get(ref),
  lookupStrongs: (code) => STRONGS_BY_CODE.get(code.toUpperCase()),
  chapterVerseCount: (book, chapter) => engMaxVerse(book, chapter) ?? 176,
  suggestXrefs: suggestXrefsForRef,
  suggestTopicsForRef,
  canonicalTopics: RB_CANONICAL_TOPICS,
  sectionsForChapter,
  keyVerseForChapter: (chap) => RB.keyVerses[chap],
  chapterEcho: (chap) => RB.complements[chap],
  entities: RB_ENTITIES,
  readingPlans: RB_READING_PLANS,
};
