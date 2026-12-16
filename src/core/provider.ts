import { type StrongsEntry, type VerseEntry } from "./bible";
import { engMaxVerse } from "./v11n-eng";

/**
 * Pure pluggable data boundary between the zero-data Interleaf core and any host client
 * (route.bible Web/iOS, Obsidian, CLI, MCP server, or the demo showcase).
 */
export interface StudyProvider {
  readonly verses: readonly VerseEntry[];
  readonly loadedChapters: readonly string[];
  readonly strongsLexicon: readonly StrongsEntry[];
  getVerse(ref: string): VerseEntry | undefined;
  lookupStrongs(code: string): StrongsEntry | undefined;
  chapterVerseCount(book: string, chapter: number): number;
}

export const emptyStudyProvider: StudyProvider = {
  verses: [],
  loadedChapters: [],
  strongsLexicon: [],
  getVerse: () => undefined,
  lookupStrongs: () => undefined,
  chapterVerseCount: (book, chapter) => engMaxVerse(book, chapter) ?? 176,
};
