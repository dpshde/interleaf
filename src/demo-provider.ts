import corpusJson from "./data/corpus.json";
import { type ChapterBlock, type StrongsEntry, type VerseEntry } from "./core/bible";
import { type StudyProvider } from "./core/provider";
import { engMaxVerse } from "./core/v11n-eng";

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
};
