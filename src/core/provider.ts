import {
  CORPUS_VERSES,
  LOADED_CHAPTERS,
  STRONGS_BY_CODE,
  STRONGS_LEXICON,
  type StrongsEntry,
  VERSE_BY_REF,
  type VerseEntry,
  versesInChapter,
} from "./bible";

/**
 * Pure pluggable data boundary between the language engine and any host client
 * (route.bible Web/iOS, Obsidian, CLI, MCP server, or this playground).
 */
export interface StudyProvider {
  readonly verses: readonly VerseEntry[];
  readonly loadedChapters: readonly string[];
  readonly strongsLexicon: readonly StrongsEntry[];
  getVerse(ref: string): VerseEntry | undefined;
  lookupStrongs(code: string): StrongsEntry | undefined;
  chapterVerseCount(book: string, chapter: number): number;
}

export const defaultStudyProvider: StudyProvider = {
  verses: CORPUS_VERSES,
  loadedChapters: LOADED_CHAPTERS,
  strongsLexicon: STRONGS_LEXICON,
  getVerse: (ref) => VERSE_BY_REF.get(ref),
  lookupStrongs: (code) => STRONGS_BY_CODE.get(code.toUpperCase()),
  chapterVerseCount: (book, chapter) => {
    const list = versesInChapter(`${book}.${chapter}`);
    return list.length > 0 ? list.length : 176;
  },
};
