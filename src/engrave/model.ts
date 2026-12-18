/**
 * Data model, Uncut Washi Sheet palettes, options, and WASM-backed note/chapter
 * extraction for Interleaf's typographic Note Engraver.
 *
 * Delegates all `.leaf` parsing, canon resolution, verse expansion, human labels,
 * and canonical ref ordering strictly to Interleaf's Rust/WASM core.
 */

import { formatActorDisplay } from "../core/actor-display";
import {
  BOOK_BY_CODE,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  type Translation,
  type VerseEntry,
} from "../core/bible";
import { isUnverifiedAi } from "../core/omnibox-clauses";
import {
  type Blame,
  type MarkArtifact,
  type MarkStyle,
  type NoteArtifact,
  type ParsedDocument,
} from "../core/parser";
import { compareCanonicalRef } from "../core/query";
import { slugifyFilename } from "../core/share";
import { engMaxVerse } from "../core/wasm-bridge";

export const ENGRAVE_MODES = ["passage", "note", "chapter"] as const;
export type EngraveMode = (typeof ENGRAVE_MODES)[number];

export const ENGRAVE_THEMES = ["vermilion", "paper", "ink", "custom"] as const;
export type EngraveTheme = (typeof ENGRAVE_THEMES)[number];

export const ENGRAVE_SHAPES = ["fit", "portrait", "square", "story", "slide"] as const;
export type EngraveShape = (typeof ENGRAVE_SHAPES)[number];

export const ENGRAVE_FONTS = ["newsreader", "literata", "sans"] as const;
export type EngraveFont = (typeof ENGRAVE_FONTS)[number];

export const ENGRAVE_TEXT_SIZES = ["small", "auto", "large"] as const;
export type EngraveTextSize = (typeof ENGRAVE_TEXT_SIZES)[number];

export const ENGRAVE_CORNERS = ["square", "soft", "round"] as const;
export type EngraveCorners = (typeof ENGRAVE_CORNERS)[number];

export const ENGRAVE_SCALES = [2, 3] as const;
export type EngraveScale = (typeof ENGRAVE_SCALES)[number];

export const DEFAULT_CUSTOM_BG = "#1d3557";

export const CORNER_RADIUS_PX: Record<EngraveCorners, number> = {
  square: 0,
  soft: 14,
  round: 28,
};

export interface EngraveOptions {
  readonly theme: EngraveTheme;
  readonly customBg: string;
  readonly shape: EngraveShape;
  readonly font: EngraveFont;
  readonly textSize: EngraveTextSize;
  readonly corners: EngraveCorners;
  readonly scale: EngraveScale;
  readonly grain: boolean;
  readonly foldRules: boolean;
  readonly showScripture: boolean;
  readonly showTags: boolean;
  readonly showAuthor: boolean;
  readonly includeAi: boolean;
}

export const DEFAULT_ENGRAVE_OPTIONS: EngraveOptions = {
  theme: "vermilion",
  customBg: DEFAULT_CUSTOM_BG,
  shape: "portrait",
  font: "newsreader",
  textSize: "auto",
  corners: "square",
  scale: 2,
  grain: true,
  foldRules: true,
  showScripture: true,
  showTags: true,
  showAuthor: true,
  includeAi: false,
};

export interface ShapeDimensions {
  readonly width: number;
  /** Fixed height in logical card px, or `null` for auto-height `fit` sheet. */
  readonly height: number | null;
  readonly label: string;
  readonly title: string;
  readonly ratioHint: number;
}

export const SHAPE_SPECS: Record<EngraveShape, ShapeDimensions> = {
  fit: {
    width: 600,
    height: null,
    label: "Fit",
    title: "Fit: grows vertically to hold the full note or chapter sheet",
    ratioHint: 0.78,
  },
  portrait: {
    width: 600,
    height: 750,
    label: "4:5",
    title: "4:5 portrait (1200×1500 at 2×) — social posts & carousels",
    ratioHint: 4 / 5,
  },
  square: {
    width: 600,
    height: 600,
    label: "1:1",
    title: "1:1 square (1200×1200 at 2×)",
    ratioHint: 1,
  },
  story: {
    width: 600,
    height: 1066,
    label: "Story",
    title: "9:16 vertical story (1200×2132 at 2×)",
    ratioHint: 9 / 16,
  },
  slide: {
    width: 960,
    height: 540,
    label: "Slide",
    title: "16:9 widescreen teaching slide (1920×1080 at 2×)",
    ratioHint: 16 / 9,
  },
};

export interface CardPalette {
  readonly bg: string;
  readonly insetBg: string;
  readonly ink: string;
  readonly inkSoft: string;
  readonly inkFaint: string;
  readonly accent: string;
  readonly accentInk: string;
  readonly rule: string;
  readonly foldCrease: string;
  readonly ai: string;
  readonly aiSoft: string;
  readonly ok: string;
  readonly okSoft: string;
  readonly isDark: boolean;
  readonly grainAlpha: number;
  readonly grainBlend: GlobalCompositeOperation;
  readonly kozoPlate: "cream" | "vermilion" | null;
  readonly highlights: Readonly<Record<MarkStyle, string>>;
}

export function normalizeHex(input: string | null | undefined): string | null {
  if (!input) return null;
  const cleaned = input.trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(cleaned)) return `#${cleaned.toLowerCase()}`;
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    const [r, g, b] = cleaned.toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function parseRgb(hex: string): [number, number, number] {
  const norm = normalizeHex(hex) ?? DEFAULT_CUSTOM_BG;
  return [
    Number.parseInt(norm.slice(1, 3), 16),
    Number.parseInt(norm.slice(3, 5), 16),
    Number.parseInt(norm.slice(5, 7), 16),
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG 2.1 contrast helper matching Interleaf & Route.Bible custom backgrounds. */
export function prefersLightInk(hex: string): boolean {
  const [r, g, b] = parseRgb(hex);
  const lum = relativeLuminance(r, g, b);
  const contrastWhite = 1.05 / (lum + 0.05);
  const contrastBlack = (lum + 0.05) / 0.05;
  return contrastWhite >= contrastBlack;
}

function mixHex(a: [number, number, number], b: [number, number, number], weightB: number): string {
  const ch = (i: number) => Math.round(a[i] * (1 - weightB) + b[i] * weightB).toString(16).padStart(2, "0");
  return `#${ch(0)}${ch(1)}${ch(2)}`;
}

function rgbaOf(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

const PAPER_HIGHLIGHTS: Readonly<Record<MarkStyle, string>> = {
  gold: "rgba(240, 198, 72, 0.34)",
  blue: "rgba(84, 148, 224, 0.26)",
  green: "rgba(88, 196, 128, 0.27)",
  pink: "rgba(235, 128, 170, 0.25)",
  purple: "rgba(164, 132, 238, 0.25)",
  orange: "rgba(242, 156, 86, 0.27)",
  underline: "rgba(26, 26, 26, 0.82)",
};

const INK_HIGHLIGHTS: Readonly<Record<MarkStyle, string>> = {
  gold: "rgba(246, 206, 78, 0.26)",
  blue: "rgba(116, 178, 250, 0.26)",
  green: "rgba(108, 214, 144, 0.24)",
  pink: "rgba(240, 136, 180, 0.26)",
  purple: "rgba(176, 146, 245, 0.28)",
  orange: "rgba(248, 166, 98, 0.26)",
  underline: "rgba(242, 237, 226, 0.82)",
};

const VERMILION_HIGHLIGHTS: Readonly<Record<MarkStyle, string>> = {
  gold: "rgba(248, 246, 231, 0.22)",
  blue: "rgba(248, 246, 231, 0.20)",
  green: "rgba(248, 246, 231, 0.20)",
  pink: "rgba(248, 246, 231, 0.20)",
  purple: "rgba(248, 246, 231, 0.20)",
  orange: "rgba(248, 246, 231, 0.22)",
  underline: "rgba(248, 246, 231, 0.88)",
};

/** Resolves strict DESIGN.md palette tokens for any Engraver theme. */
export function resolveCardPalette(theme: EngraveTheme, customBg: string): CardPalette {
  switch (theme) {
    case "paper":
      return {
        bg: "#FAF8F1",
        insetBg: "#F0EADE",
        ink: "#1A1A1A",
        inkSoft: "#5C5851",
        inkFaint: "#847E74",
        accent: "#C33D29",
        accentInk: "#9D2B1B",
        rule: "rgba(26, 26, 26, 0.14)",
        foldCrease: "rgba(26, 26, 26, 0.065)",
        ai: "#683EA1",
        aiSoft: "rgba(104, 62, 161, 0.10)",
        ok: "#1D6840",
        okSoft: "rgba(29, 104, 64, 0.10)",
        isDark: false,
        grainAlpha: 0.72,
        grainBlend: "multiply",
        kozoPlate: "cream",
        highlights: PAPER_HIGHLIGHTS,
      };
    case "ink":
      return {
        bg: "#1B1A18",
        insetBg: "#23211E",
        ink: "#F2EDE2",
        inkSoft: "#A8A094",
        inkFaint: "#787167",
        accent: "#F07867",
        accentInk: "#F07867",
        rule: "rgba(242, 237, 226, 0.14)",
        foldCrease: "rgba(242, 237, 226, 0.06)",
        ai: "#C2A0F2",
        aiSoft: "rgba(194, 160, 242, 0.14)",
        ok: "#6CD09A",
        okSoft: "rgba(108, 208, 154, 0.14)",
        isDark: true,
        grainAlpha: 0.045,
        grainBlend: "screen",
        kozoPlate: null,
        highlights: INK_HIGHLIGHTS,
      };
    case "vermilion":
      return {
        bg: "#C33D29",
        insetBg: "rgba(248, 246, 231, 0.10)",
        ink: "#F8F6E7",
        inkSoft: "#F6DFD4",
        inkFaint: "rgba(248, 246, 231, 0.72)",
        accent: "#F8F6E7",
        accentInk: "#F8F6E7",
        rule: "rgba(248, 246, 231, 0.24)",
        foldCrease: "rgba(248, 246, 231, 0.12)",
        ai: "#F8F6E7",
        aiSoft: "rgba(248, 246, 231, 0.16)",
        ok: "#F8F6E7",
        okSoft: "rgba(248, 246, 231, 0.16)",
        isDark: true,
        grainAlpha: 0.78,
        grainBlend: "source-over",
        kozoPlate: "vermilion",
        highlights: VERMILION_HIGHLIGHTS,
      };
    case "custom": {
      const hex = normalizeHex(customBg) ?? DEFAULT_CUSTOM_BG;
      const bgRgb = parseRgb(hex);
      const dark = prefersLightInk(hex);
      const fgRgb: [number, number, number] = dark ? [248, 246, 238] : [26, 26, 26];
      const fgHex = dark ? "#F8F6EE" : "#1A1A1A";
      return {
        bg: hex,
        insetBg: rgbaOf(fgRgb, dark ? 0.075 : 0.055),
        ink: fgHex,
        inkSoft: mixHex(bgRgb, fgRgb, dark ? 0.76 : 0.70),
        inkFaint: mixHex(bgRgb, fgRgb, dark ? 0.56 : 0.52),
        accent: dark ? mixHex(bgRgb, [248, 246, 238], 0.88) : mixHex(bgRgb, [26, 26, 26], 0.84),
        accentInk: dark ? mixHex(bgRgb, [248, 246, 238], 0.88) : mixHex(bgRgb, [26, 26, 26], 0.84),
        rule: rgbaOf(fgRgb, dark ? 0.18 : 0.15),
        foldCrease: rgbaOf(fgRgb, dark ? 0.07 : 0.06),
        ai: dark ? "#D5BCFA" : "#683EA1",
        aiSoft: dark ? "rgba(213, 188, 250, 0.16)" : "rgba(104, 62, 161, 0.10)",
        ok: dark ? "#86E2B0" : "#1D6840",
        okSoft: dark ? "rgba(134, 226, 176, 0.16)" : "rgba(29, 104, 64, 0.10)",
        isDark: dark,
        grainAlpha: dark ? 0.045 : 0.085,
        grainBlend: dark ? "screen" : "multiply",
        kozoPlate: null,
        highlights: dark ? INK_HIGHLIGHTS : PAPER_HIGHLIGHTS,
      };
    }
  }
}

export interface ScriptureHighlightSpan {
  readonly start: number;
  readonly end: number;
  readonly style: MarkStyle;
}

export interface EngraveScriptureVerse {
  readonly verse: number;
  readonly text: string;
  readonly wholeStyle: MarkStyle | null;
  readonly spans: readonly ScriptureHighlightSpan[];
}

export interface EngraveNoteEntry {
  readonly id: string;
  readonly ref: string;
  readonly refLabel: string;
  readonly scopeKind: "book" | "chapter" | "verse";
  readonly text: string;
  readonly tags: readonly string[];
  readonly blame: Blame;
  readonly line: number;
  readonly endLine: number;
  readonly verses: readonly EngraveScriptureVerse[];
  readonly truncatedVerseCount: number;
  readonly translation: Translation;
}

export interface EngraveChapterOption {
  readonly chapter: string;
  readonly label: string;
  readonly noteCount: number;
  readonly aiCount: number;
}

export interface EngravePassageData {
  readonly ref: string;
  readonly refLabel: string;
  readonly chapterKey: string;
  readonly startVerse: number;
  readonly endVerse: number;
  readonly chapterVerseCount: number;
  readonly verses: readonly EngraveScriptureVerse[];
  readonly truncatedVerseCount: number;
  readonly translation: Translation;
}

export interface EngraveSourceData {
  readonly studyTitle: string;
  readonly headerBy: string | null;
  readonly headerDate: string | null;
  readonly translation: Translation;
  readonly mode: EngraveMode;
  readonly chapterKey: string;
  readonly chapterLabel: string;
  /** Standalone Scripture verse or verse range for `passage` mode (or zero-notes fallback). */
  readonly selectedPassage: EngravePassageData | null;
  /** Book-level notes are supported in `note` mode too. */
  readonly selectedNote: EngraveNoteEntry | null;
  /** Chapter-level overview notes for `chapterKey`. */
  readonly chapterOverviewNotes: readonly EngraveNoteEntry[];
  /** Verse-level notes inside `chapterKey` in canonical order. */
  readonly chapterVerseNotes: readonly EngraveNoteEntry[];
  /** Total hidden unverified AI notes in this chapter (when `includeAi` is false). */
  readonly hiddenAiCount: number;
  /** All selectable notes in the study for the quick switcher. */
  readonly allNotes: readonly {
    readonly id: string;
    readonly ref: string;
    readonly refLabel: string;
    readonly preview: string;
    readonly isAi: boolean;
  }[];
  /** All chapters with at least one note in the study. */
  readonly chaptersWithNotes: readonly EngraveChapterOption[];
}

const MAX_QUOTE_VERSES = 4;
const MAX_PASSAGE_VERSES = 8;

/** Computes non-overlapping inline phrase highlight spans inside one verse string. */
export function computeVerseHighlightSpans(
  verseText: string,
  marks: readonly MarkArtifact[],
): { readonly wholeStyle: MarkStyle | null; readonly spans: readonly ScriptureHighlightSpan[] } {
  const wholeMark = marks.find((m) => !m.quote);
  const phraseMarks = marks.filter((m) => Boolean(m.quote));
  const spans: ScriptureHighlightSpan[] = [];
  const lower = verseText.toLowerCase();

  for (const m of phraseMarks) {
    const needle = (m.quote ?? "").trim().toLowerCase();
    if (needle.length < 2) continue;
    const idx = lower.indexOf(needle);
    if (idx < 0) continue;
    const end = idx + needle.length;
    if (!spans.some((s) => idx < s.end && end > s.start)) {
      spans.push({ start: idx, end, style: m.style });
    }
  }
  spans.sort((a, b) => a.start - b.start);
  return {
    wholeStyle: wholeMark?.style ?? null,
    spans,
  };
}

function buildScriptureExcerpt(
  ref: string,
  marksByVerse: ReadonlyMap<string, readonly MarkArtifact[]>,
  verseLookup: ReadonlyMap<string, VerseEntry>,
  translation: Translation,
  maxVerses = MAX_QUOTE_VERSES,
): { readonly verses: readonly EngraveScriptureVerse[]; readonly truncatedVerseCount: number } {
  const parsed = parseRef(ref);
  if (!parsed || parsed.verseStart === null) {
    return { verses: [], truncatedVerseCount: 0 };
  }
  const allRefs = expandRefToVerses(ref);
  const slice = allRefs.slice(0, maxVerses);
  const verses: EngraveScriptureVerse[] = [];
  for (const vr of slice) {
    const entry = verseLookup.get(vr);
    if (!entry) continue;
    const text = entry.text[translation] || entry.text.BSB;
    const vMarks = (marksByVerse.get(vr) ?? []).filter((m) => !isUnverifiedAi(m.blame));
    const { wholeStyle, spans } = computeVerseHighlightSpans(text, vMarks);
    verses.push({
      verse: entry.verse,
      text,
      wholeStyle,
      spans,
    });
  }
  return {
    verses,
    truncatedVerseCount: Math.max(0, allRefs.length - slice.length),
  };
}

function scopeKindOf(ref: string): "book" | "chapter" | "verse" {
  const p = parseRef(ref);
  if (!p || p.chapter === null) return "book";
  if (p.verseStart === null) return "chapter";
  return "verse";
}

function chapterKeyOfRef(ref: string): string | null {
  const p = parseRef(ref);
  if (!p || p.chapter === null) return null;
  return `${p.book}.${p.chapter}`;
}

function noteSnippet(text: string): string {
  const first =
    text
      .split("\n")
      .map((l) => l.trim().replace(/^[-*]+\s+/, ""))
      .find((l) => l.length > 0) ?? "";
  return first.length > 44 ? `${first.slice(0, 43)}…` : first;
}

function toEngraveNoteEntry(
  note: NoteArtifact,
  marksByVerse: ReadonlyMap<string, readonly MarkArtifact[]>,
  verseLookup: ReadonlyMap<string, VerseEntry>,
  translation: Translation,
): EngraveNoteEntry {
  const excerpt = buildScriptureExcerpt(note.ref, marksByVerse, verseLookup, translation);
  return {
    id: note.id,
    ref: note.ref,
    refLabel: humanRefLabel(note.ref),
    scopeKind: scopeKindOf(note.ref),
    text: note.text,
    tags: note.tags,
    blame: note.blame,
    line: note.line,
    endLine: note.endLine,
    verses: excerpt.verses,
    truncatedVerseCount: excerpt.truncatedVerseCount,
    translation,
  };
}

function buildPassageData(
  targetPassageRef: string | null | undefined,
  activeChapter: string,
  marksByVerse: ReadonlyMap<string, readonly MarkArtifact[]>,
  verseLookup: ReadonlyMap<string, VerseEntry>,
  translation: Translation,
): EngravePassageData | null {
  let parsed = targetPassageRef ? parseRef(targetPassageRef) : null;
  if (!parsed || parsed.chapter === null || parsed.verseStart === null) {
    const fallbackChap = parseRef(activeChapter);
    if (!fallbackChap || fallbackChap.chapter === null) return null;
    parsed = parseRef(`${fallbackChap.book}.${fallbackChap.chapter}.1`);
  }
  if (!parsed || parsed.chapter === null || parsed.verseStart === null) return null;

  const chapterKey = `${parsed.book}.${parsed.chapter}`;
  const chapterVerseCount = engMaxVerse(parsed.book, parsed.chapter) ?? 176;
  const startVerse = Math.max(1, Math.min(chapterVerseCount, parsed.verseStart));
  const rawEnd =
    parsed.endChapter !== null && parsed.endChapter !== parsed.chapter
      ? chapterVerseCount
      : (parsed.verseEnd ?? startVerse);
  const endVerse = Math.max(startVerse, Math.min(chapterVerseCount, rawEnd));
  const canonicalRef =
    startVerse === endVerse ? `${chapterKey}.${startVerse}` : `${chapterKey}.${startVerse}-${endVerse}`;
  const excerpt = buildScriptureExcerpt(
    canonicalRef,
    marksByVerse,
    verseLookup,
    translation,
    MAX_PASSAGE_VERSES,
  );
  return {
    ref: canonicalRef,
    refLabel: humanRefLabel(canonicalRef),
    chapterKey,
    startVerse,
    endVerse,
    chapterVerseCount,
    verses: excerpt.verses,
    truncatedVerseCount: excerpt.truncatedVerseCount,
    translation,
  };
}

/**
 * Extracts structured passage, single-note, and full-chapter note payloads for the
 * Engraver Studio from Interleaf's already-parsed `ParsedDocument` and hydrated verse corpus.
 */
export function buildEngraveSourceData(params: {
  readonly doc: ParsedDocument;
  readonly marksByVerse: ReadonlyMap<string, readonly MarkArtifact[]>;
  readonly verseLookup: ReadonlyMap<string, VerseEntry>;
  readonly translation: Translation;
  readonly mode: EngraveMode;
  readonly targetNoteId: string | null;
  readonly targetChapter: string;
  readonly targetPassageRef?: string | null;
  readonly includeAi: boolean;
}): EngraveSourceData {
  const {
    doc,
    marksByVerse,
    verseLookup,
    translation,
    mode,
    targetNoteId,
    targetChapter,
    targetPassageRef,
    includeAi,
  } = params;
  const rawNotes = doc.artifacts.filter((a): a is NoteArtifact => a.kind === "note");

  // Sort all notes in canonical Bible order (preserving document order within same ref)
  const sortedNotes = [...rawNotes].sort((a, b) => {
    const cmp = compareCanonicalRef(a.ref, b.ref);
    return cmp !== 0 ? cmp : a.line - b.line;
  });

  // Collect chapters that have notes (chapter-level or verse-level)
  const chapterStats = new Map<string, { noteCount: number; aiCount: number }>();
  for (const n of sortedNotes) {
    const ck = chapterKeyOfRef(n.ref);
    if (!ck) continue;
    const prev = chapterStats.get(ck) ?? { noteCount: 0, aiCount: 0 };
    const ai = isUnverifiedAi(n.blame);
    chapterStats.set(ck, {
      noteCount: prev.noteCount + 1,
      aiCount: prev.aiCount + (ai ? 1 : 0),
    });
  }

  const chaptersWithNotes: EngraveChapterOption[] = [...chapterStats.entries()]
    .sort((a, b) => compareCanonicalRef(a[0], b[0]))
    .map(([chapter, st]) => ({
      chapter,
      label: humanRefLabel(chapter),
      noteCount: st.noteCount,
      aiCount: st.aiCount,
    }));

  // Resolve active chapter: prefer targetChapter if it has notes, otherwise keep targetChapter
  // (so empty state is honest) unless targetChapter is empty.
  const activeChapter = targetChapter || chaptersWithNotes[0]?.chapter || "ROM.8";

  // All notes inside activeChapter
  const inChapter = sortedNotes.filter((n) => chapterKeyOfRef(n.ref) === activeChapter);
  const chapterAiNotes = inChapter.filter((n) => isUnverifiedAi(n.blame));
  const chapterHumanOrVerified = inChapter.filter((n) => !isUnverifiedAi(n.blame));

  // If a chapter only has AI-proposed notes, show them cleanly rather than a blank canvas
  const visibleInChapter =
    includeAi || chapterHumanOrVerified.length === 0 ? inChapter : chapterHumanOrVerified;
  const hiddenAiCount =
    includeAi || chapterHumanOrVerified.length === 0 ? 0 : chapterAiNotes.length;

  const chapterOverviewNotes: EngraveNoteEntry[] = [];
  const chapterVerseNotes: EngraveNoteEntry[] = [];
  for (const n of visibleInChapter) {
    const entry = toEngraveNoteEntry(n, marksByVerse, verseLookup, translation);
    if (entry.scopeKind === "chapter") chapterOverviewNotes.push(entry);
    else chapterVerseNotes.push(entry);
  }

  // Resolve selected single note
  let pickedNote: NoteArtifact | null = null;
  if (targetNoteId) {
    pickedNote = sortedNotes.find((n) => n.id === targetNoteId) ?? null;
  }
  if (!pickedNote) {
    pickedNote =
      inChapter.find((n) => !isUnverifiedAi(n.blame) && scopeKindOf(n.ref) === "verse") ??
      inChapter[0] ??
      sortedNotes.find((n) => !isUnverifiedAi(n.blame)) ??
      sortedNotes[0] ??
      null;
  }

  const selectedNote = pickedNote
    ? toEngraveNoteEntry(pickedNote, marksByVerse, verseLookup, translation)
    : null;

  const parsedChap = parseRef(activeChapter);
  const chapBookName = parsedChap ? BOOK_BY_CODE.get(parsedChap.book)?.name ?? parsedChap.book : "";
  const chapterLabel =
    parsedChap && parsedChap.chapter !== null
      ? `${chapBookName} ${parsedChap.chapter}`
      : humanRefLabel(activeChapter);

  const selectedPassage = buildPassageData(
    targetPassageRef,
    activeChapter,
    marksByVerse,
    verseLookup,
    translation,
  );

  return {
    studyTitle: doc.header.title?.trim() || "Interleaf Study",
    headerBy: doc.header.by,
    headerDate: doc.header.date,
    translation,
    mode,
    chapterKey: activeChapter,
    chapterLabel,
    selectedPassage,
    selectedNote,
    chapterOverviewNotes,
    chapterVerseNotes,
    hiddenAiCount,
    allNotes: sortedNotes.map((n) => ({
      id: n.id,
      ref: n.ref,
      refLabel: humanRefLabel(n.ref),
      preview: noteSnippet(n.text),
      isAi: isUnverifiedAi(n.blame),
    })),
    chaptersWithNotes,
  };
}

/** Formats author & provenance metadata strictly obeying DESIGN.md's human–AI boundary. */
export function formatNoteProvenance(
  blame: Blame,
  headerBy: string | null,
  headerDate: string | null,
  includeAuthor: boolean,
): {
  readonly authorText: string | null;
  readonly dateText: string | null;
  readonly aiBadge: { readonly label: string; readonly verified: boolean } | null;
} {
  const isAi = blame.by.startsWith("ai:");
  const dateText = blame.date ?? headerDate ?? null;

  if (isAi) {
    const modelName = formatActorDisplay(blame.by);
    if (blame.verifiedBy) {
      const verifier = formatActorDisplay(blame.verifiedBy);
      const label = blame.verifiedDate
        ? `${modelName} · verified ${verifier} ${blame.verifiedDate}`
        : `${modelName} · verified ${verifier}`;
      return { authorText: null, dateText: includeAuthor ? dateText : null, aiBadge: { label, verified: true } };
    }
    return {
      authorText: null,
      dateText: includeAuthor ? dateText : null,
      aiBadge: { label: `${modelName} · proposed`, verified: false },
    };
  }

  if (!includeAuthor) {
    return { authorText: null, dateText: null, aiBadge: null };
  }

  const effectiveActor = blame.by || headerBy;
  const authorText = effectiveActor ? formatActorDisplay(effectiveActor) : null;
  return { authorText, dateText, aiBadge: null };
}

/** Builds a clean standalone `.leaf` snippet for sharing one note or one chapter's notes via `/s#v1.`. */
export function buildEngravedLeafSlice(data: EngraveSourceData): string {
  const headerBy = data.headerBy ?? "human:reader";
  const lines: string[] = [];
  const escapeQ = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const title =
    data.mode === "note" && data.selectedNote
      ? `${data.selectedNote.refLabel} — ${data.studyTitle}`
      : `${data.chapterLabel} Notes — ${data.studyTitle}`;

  lines.push(`title "${escapeQ(title)}"`);
  lines.push("v11n eng");
  lines.push(`by ${headerBy}`);
  if (data.headerDate) lines.push(`date ${data.headerDate}`);

  const entries: readonly EngraveNoteEntry[] =
    data.mode === "note"
      ? data.selectedNote
        ? [data.selectedNote]
        : []
      : [...data.chapterOverviewNotes, ...data.chapterVerseNotes];

  const byRef = new Map<string, EngraveNoteEntry[]>();
  for (const e of entries) {
    const list = byRef.get(e.ref);
    if (list) list.push(e);
    else byRef.set(e.ref, [e]);
  }

  for (const [ref, list] of byRef.entries()) {
    lines.push("");
    lines.push(`@${ref}`);
    for (const n of list) {
      const tags = n.tags.length > 0 ? ` ${n.tags.join(" ")}` : "";
      const metaParts: string[] = [];
      if (n.blame.by && n.blame.by !== headerBy) metaParts.push(`by ${n.blame.by}`);
      if (n.blame.verifiedBy) {
        metaParts.push(
          n.blame.verifiedDate
            ? `verified ${n.blame.verifiedBy} ${n.blame.verifiedDate}`
            : `verified ${n.blame.verifiedBy}`,
        );
      }
      if (n.blame.date && n.blame.date !== data.headerDate) {
        metaParts.push(`date ${n.blame.date}`);
      }
      const meta = metaParts.length > 0 ? ` [${metaParts.join(", ")}]` : "";
      const multi = n.text.includes("\n") || n.text.length > 140 || n.text.trimStart().startsWith("- ");
      if (!multi) {
        lines.push(`  note "${escapeQ(n.text)}"${tags}${meta}`);
      } else {
        lines.push(`  note:${tags}${meta}`);
        for (const row of n.text.split("\n")) {
          lines.push(row.trim().length === 0 ? "" : `    ${row}`);
        }
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

/** Deterministic download filename for an engraved note or chapter card/deck. */
export function buildEngraveFileBase(
  data: EngraveSourceData,
  options: EngraveOptions,
): string {
  const refSlug =
    data.mode === "passage" && data.selectedPassage
      ? slugifyFilename(data.selectedPassage.ref.toLowerCase().replace(/\./g, "-"))
      : data.mode === "note" && data.selectedNote
        ? slugifyFilename(data.selectedNote.ref.toLowerCase().replace(/\./g, "-"))
        : `${slugifyFilename(data.chapterKey.toLowerCase().replace(/\./g, "-"))}-notes`;
  return `interleaf-${refSlug}-${options.theme}-${options.shape}-${options.scale}x`;
}

/** Counts how many Advanced controls differ from built-in defaults. */
export function countChangedAdvancedOptions(options: EngraveOptions): number {
  let n = 0;
  if (options.font !== DEFAULT_ENGRAVE_OPTIONS.font) n++;
  if (options.corners !== DEFAULT_ENGRAVE_OPTIONS.corners) n++;
  if (options.scale !== DEFAULT_ENGRAVE_OPTIONS.scale) n++;
  if (options.grain !== DEFAULT_ENGRAVE_OPTIONS.grain) n++;
  if (options.foldRules !== DEFAULT_ENGRAVE_OPTIONS.foldRules) n++;
  return n;
}

const PREFS_KEY = "interleaf.engraver.v2";

export function loadSavedEngraveOptions(): EngraveOptions {
  try {
    const raw = globalThis.localStorage?.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_ENGRAVE_OPTIONS;
    const parsed = JSON.parse(raw) as Partial<EngraveOptions>;
    const theme = ENGRAVE_THEMES.includes(parsed.theme as EngraveTheme)
      ? (parsed.theme as EngraveTheme)
      : DEFAULT_ENGRAVE_OPTIONS.theme;
    const shape = ENGRAVE_SHAPES.includes(parsed.shape as EngraveShape)
      ? (parsed.shape as EngraveShape)
      : DEFAULT_ENGRAVE_OPTIONS.shape;
    const font = ENGRAVE_FONTS.includes(parsed.font as EngraveFont)
      ? (parsed.font as EngraveFont)
      : DEFAULT_ENGRAVE_OPTIONS.font;
    const textSize = ENGRAVE_TEXT_SIZES.includes(parsed.textSize as EngraveTextSize)
      ? (parsed.textSize as EngraveTextSize)
      : DEFAULT_ENGRAVE_OPTIONS.textSize;
    const corners = ENGRAVE_CORNERS.includes(parsed.corners as EngraveCorners)
      ? (parsed.corners as EngraveCorners)
      : DEFAULT_ENGRAVE_OPTIONS.corners;
    const scale = ENGRAVE_SCALES.includes(parsed.scale as EngraveScale)
      ? (parsed.scale as EngraveScale)
      : DEFAULT_ENGRAVE_OPTIONS.scale;
    const customBg = normalizeHex(parsed.customBg) ?? DEFAULT_CUSTOM_BG;
    return {
      theme,
      customBg,
      shape,
      font,
      textSize,
      corners,
      scale,
      grain: typeof parsed.grain === "boolean" ? parsed.grain : DEFAULT_ENGRAVE_OPTIONS.grain,
      foldRules: typeof parsed.foldRules === "boolean" ? parsed.foldRules : DEFAULT_ENGRAVE_OPTIONS.foldRules,
      showScripture:
        typeof parsed.showScripture === "boolean"
          ? parsed.showScripture
          : DEFAULT_ENGRAVE_OPTIONS.showScripture,
      showTags: typeof parsed.showTags === "boolean" ? parsed.showTags : DEFAULT_ENGRAVE_OPTIONS.showTags,
      showAuthor:
        typeof parsed.showAuthor === "boolean" ? parsed.showAuthor : DEFAULT_ENGRAVE_OPTIONS.showAuthor,
      includeAi: typeof parsed.includeAi === "boolean" ? parsed.includeAi : DEFAULT_ENGRAVE_OPTIONS.includeAi,
    };
  } catch {
    return DEFAULT_ENGRAVE_OPTIONS;
  }
}

export function saveEngraveOptions(options: EngraveOptions): void {
  try {
    globalThis.localStorage?.setItem(PREFS_KEY, JSON.stringify(options));
  } catch {
    // Ignore restricted storage contexts
  }
}

export function canCopyPngToClipboard(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem === "function"
  );
}

export function canShareFilesNative(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.share !== "function") return false;
  if (typeof navigator.canShare !== "function") return false;
  try {
    return navigator.canShare({
      files: [new File([new Uint8Array(1)], "card.png", { type: "image/png" })],
    });
  } catch {
    return false;
  }
}
