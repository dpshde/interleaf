import { type StrongsEntry, type VerseEntry } from "./bible";
import { engMaxVerse } from "./wasm-bridge";

export interface SuggestedXref {
  readonly ref: string;
  readonly votes?: number;
  readonly source?: string;
}

export interface PericopeSection {
  readonly ref: string;
  readonly title: string;
}

export interface SuggestedEntity {
  readonly name: string;
  readonly kind: string;
  readonly description?: string;
  readonly verses?: number;
}

export interface ChapterNoteStarter {
  readonly id: string;
  readonly kind: "echo" | "cross" | "key" | "topic" | "prompt";
  readonly ref?: string;
  readonly label: string;
  readonly badge: string;
  readonly prefill: string;
}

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
  /** Optional word-level BSB English phrase -> Strong's code alignments for a verse (`[[phrase, code], ...]`) */
  strongsWordsForVerse?(ref: string): ReadonlyArray<readonly [string, string]>;
  chapterVerseCount(book: string, chapter: number): number;
  // Optional route.bible-grade dataset hooks for context-aware syntax suggestions
  suggestXrefs?(ref: string): readonly SuggestedXref[];
  suggestTopicsForRef?(ref: string): readonly string[];
  readonly canonicalTopics?: readonly string[];
  sectionsForChapter?(chapterRef: string): readonly PericopeSection[];
  keyVerseForChapter?(chapterRef: string): string | undefined;
  chapterEcho?(chapterRef: string): string | undefined;
  crossTestamentForChapter?(chapterRef: string): readonly string[];
  readonly entities?: readonly SuggestedEntity[];
  readonly readingPlans?: readonly string[];
}

export const emptyStudyProvider: StudyProvider = {
  verses: [],
  loadedChapters: [],
  strongsLexicon: [],
  getVerse: () => undefined,
  lookupStrongs: () => undefined,
  chapterVerseCount: (book, chapter) => engMaxVerse(book, chapter) ?? 176,
};
