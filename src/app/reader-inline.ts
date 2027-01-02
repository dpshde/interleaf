import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import {
  buildVerseRange,
  type ChapterBlock,
  displayVerseNumber,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  type Translation,
  type VerseEntry,
  type Versification,
} from "../core/bible";
import { STRONGS_WORD_PATTERNS } from "../core/omnibox-clauses";
import type { MarkArtifact, MarkStyle } from "../core/parser";
import { findPhraseSpan, findPhraseSpans } from "../core/wasm-bridge";
import { demoStudyProvider, STRONGS_BY_CODE, VERSE_BY_REF } from "../demo-provider";
import { Msg, renderNoteInlineSegments } from "./def";

export interface ChapterSectionParagraph {
  readonly blockIdx: number;
  readonly poetry: boolean;
  readonly verses: readonly string[];
}

export interface ChapterSectionGroup {
  readonly id: string;
  readonly heading: string | null;
  readonly paragraphs: readonly ChapterSectionParagraph[];
  readonly verses: readonly string[];
  readonly canonicalRef: string;
}

/**
 * Partitions a chapter's layout blocks into USFM pericope sections anchored by
 * section headings (`heading` blocks). Any paragraphs appearing before the first
 * heading are collected into a leading implicit section (`heading: null`) so no
 * verses or margin notes are ever orphaned.
 */
export function groupChapterBlocksIntoSections(
  chapKey: string,
  blocks: readonly ChapterBlock[],
): readonly ChapterSectionGroup[] {
  const raw: Array<{
    heading: string | null;
    paragraphs: ChapterSectionParagraph[];
    verses: string[];
  }> = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.kind === "heading") {
      raw.push({ heading: block.text, paragraphs: [], verses: [] });
      continue;
    }
    let current = raw[raw.length - 1];
    if (!current) {
      current = { heading: null, paragraphs: [], verses: [] };
      raw.push(current);
    }
    current.paragraphs.push({
      blockIdx: i,
      poetry: block.poetry,
      verses: block.verses,
    });
    for (const vr of block.verses) {
      current.verses.push(vr);
    }
  }

  return raw.map((sec, idx) => ({
    id: `sec:${chapKey}:${idx}`,
    heading: sec.heading,
    paragraphs: sec.paragraphs,
    verses: sec.verses,
    canonicalRef:
      sec.verses.length > 0
        ? buildVerseRange(sec.verses[0], sec.verses[sec.verses.length - 1]).canonical
        : chapKey,
  }));
}

/**
 * Formats a compact verse label for a note shown inside a multi-verse passage
 * or USFM section view (e.g. `v. 8`, `vv. 1–4`, or full ref if cross-chapter).
 */
export function formatNoteVerseBadge(noteRef: string, viewV11n: Versification): string {
  const parsed = parseRef(noteRef);
  if (
    parsed &&
    parsed.chapter !== null &&
    parsed.verseStart !== null &&
    (parsed.endChapter === null || parsed.endChapter === parsed.chapter)
  ) {
    const startRef = `${parsed.book}.${parsed.chapter}.${parsed.verseStart}`;
    const startV = VERSE_BY_REF.get(startRef);
    const startLbl = startV
      ? displayVerseNumber(startV, viewV11n).label
      : String(parsed.verseStart);
    if (parsed.verseEnd !== null && parsed.verseEnd !== parsed.verseStart) {
      const endRef = `${parsed.book}.${parsed.chapter}.${parsed.verseEnd}`;
      const endV = VERSE_BY_REF.get(endRef);
      const endLbl = endV
        ? displayVerseNumber(endV, viewV11n).label
        : String(parsed.verseEnd);
      return `vv. ${startLbl}–${endLbl}`;
    }
    return `v. ${startLbl}`;
  }
  return humanRefLabel(noteRef);
}

interface TextSpan {
  readonly start: number;
  readonly end: number;
  readonly style: MarkStyle;
  readonly title?: string;
}

function quoteMatchesAnyVerseInRange(mark: MarkArtifact, translation: Translation): boolean {
  if (!mark.quote) return true;
  return expandRefToVerses(mark.ref).some(
    (vr) => findPhraseSpan(VERSE_BY_REF.get(vr)?.text[translation] ?? "", mark.quote!) !== null,
  );
}

export function resolveWholeVerseMark(
  verse: VerseEntry,
  translation: Translation,
  staticMarks: readonly MarkArtifact[],
): { readonly wrapMark: MarkArtifact | null; readonly translationFallbackMark: MarkArtifact | null } {
  const fullText = verse.text[translation];
  const visualMarks = staticMarks.filter((m) => m.style !== "none");
  const wholeVerseMark = visualMarks.find((m) => m.quote === null) ?? null;
  let translationFallbackMark: MarkArtifact | null = null;
  for (const m of visualMarks) {
    if (!m.quote) continue;
    if (findPhraseSpan(fullText, m.quote) === null && !quoteMatchesAnyVerseInRange(m, translation)) {
      translationFallbackMark = m;
    }
  }
  return {
    wrapMark: wholeVerseMark ?? translationFallbackMark,
    translationFallbackMark,
  };
}

/**
 * Renders pure flowing inline text with real paper-book highlighting (`box-decoration-break: clone`),
 * NEVER full-width verse boxes.
 */
export function renderInlineVerseText(
  h: Html.H<Msg>,
  verse: VerseEntry,
  translation: Translation,
  staticMarks: readonly MarkArtifact[],
  ruleMarks: readonly MarkArtifact[],
  wrapWholeVerse = true,
) {
  const fullText = verse.text[translation];
  const visualMarks = staticMarks.filter((m) => m.style !== "none");
  const wholeVerseMark = visualMarks.find((m) => m.quote === null);
  const spans: TextSpan[] = [];
  let translationFallbackMark: MarkArtifact | null = null;

  for (const m of visualMarks) {
    if (!m.quote) continue;
    const sp = findPhraseSpan(fullText, m.quote);
    if (sp) {
      spans.push({ start: sp.start, end: sp.end, style: m.style });
    } else if (!quoteMatchesAnyVerseInRange(m, translation)) {
      // Genuine cross-translation mismatch (e.g. BSB "loving devotion" viewed in KJV)
      translationFallbackMark = m;
    }
  }

  // Strong's & text rules highlight only the aligned word(s) inline
  const alignedWords = demoStudyProvider.strongsWordsForVerse?.(verse.ref) ?? [];
  const lowerFull = fullText.toLowerCase();
  const pushSpan = (start: number, end: number, style: MarkStyle, title?: string) => {
    if (start < 0 || end <= start) return;
    if (!spans.some((sp) => start < sp.end && end > sp.start)) {
      spans.push({ start, end, style, title });
    }
  };

  for (const rm of ruleMarks) {
    if (rm.quote) {
      for (const sp of findPhraseSpans(fullText, rm.quote, true)) {
        pushSpan(sp.start, sp.end, rm.style, rm.ruleName);
      }
      continue;
    }

    for (const code of rm.matchedStrongs ?? []) {
      const s = STRONGS_BY_CODE.get(code);
      const tip = s ? `${code} ${s.lemma} (${s.translit}) — ${rm.ruleName}` : rm.ruleName;
      let hitAny = false;

      if (alignedWords.length > 0) {
        for (const [wordSpan, wCode] of alignedWords) {
          if (wCode !== code) continue;
          const wLower = wordSpan.toLowerCase();
          const escaped = wLower.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const re = new RegExp(`\\b${escaped}\\b`, "gi");
          for (const m of fullText.matchAll(re)) {
            const start = m.index ?? 0;
            pushSpan(start, start + m[0].length, rm.style, tip);
            hitAny = true;
          }
          if (!hitAny) {
            const idx = lowerFull.indexOf(wLower);
            if (idx !== -1) {
              pushSpan(idx, idx + wordSpan.length, rm.style, tip);
              hitAny = true;
            }
          }
        }
      }

      if (!hitAny) {
        const fallbackRe =
          STRONGS_WORD_PATTERNS[code] ??
          (s
            ? new RegExp(
                `\\b(?:${s.gloss
                  .split(/[,;/]+/)
                  .map((g) => g.trim())
                  .filter((g) => g.length >= 3)
                  .map((g) => g.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
                  .join("|")})\\b`,
                "gi",
              )
            : null);
        if (fallbackRe) {
          for (const m of fullText.matchAll(fallbackRe)) {
            const start = m.index ?? 0;
            pushSpan(start, start + m[0].length, rm.style, tip);
          }
        }
      }
    }
  }

  spans.sort((a, b) => a.start - b.start);
  const cleanSpans: TextSpan[] = [];
  for (const sp of spans) {
    const prev = cleanSpans[cleanSpans.length - 1];
    if (!prev || sp.start >= prev.end) cleanSpans.push(sp);
  }

  const children: Array<View.Content<Msg>> = [];
  let cursor = 0;
  for (const sp of cleanSpans) {
    if (sp.start > cursor) children.push(h.text(fullText.slice(cursor, sp.start)));
    children.push(
      h.mark
        .key(`hl:${verse.ref}:${sp.start}`)
        .class(`book-hl hl-${sp.style}`)
        .attr("title", sp.title)
        .children(fullText.slice(sp.start, sp.end)),
    );
    cursor = sp.end;
  }
  if (cursor < fullText.length) children.push(h.text(fullText.slice(cursor)));

  const wrapMark = wholeVerseMark ?? translationFallbackMark;
  if (wrapMark && (wrapWholeVerse || wrapMark.style === "underline")) {
    return h.span
      .class(`book-hl hl-${wrapMark.style}`)
      .attr(
        "title",
        translationFallbackMark
          ? translationFallbackMark.tr
            ? `Anchored in ${translationFallbackMark.tr}: "${translationFallbackMark.quote}"`
            : `Phrase: "${translationFallbackMark.quote}"`
          : undefined,
      )
      .children(...children);
  }
  return h.span.children(...children);
}

const NOTE_BULLET_RE = /^(\s*)(-{1,3}|[*•])\s+(.*)$/;

function hasRichNoteBulletsOrLines(text: string): boolean {
  const normalized = text.replace(/\r\n/g, "\n");
  if (normalized.includes("\n")) return true;
  return NOTE_BULLET_RE.test(normalized);
}

export function renderNoteRichLines(
  h: Html.H<Msg>,
  text: string,
  keyPrefix: string,
): Array<View.Content<Msg>> {
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  const out: Array<View.Content<Msg>> = [];
  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (!line.trim()) continue;
    const bullet = line.match(NOTE_BULLET_RE);
    if (bullet) {
      const leadingSpaces = bullet[1].length;
      const rawMarker = bullet[2];
      const dashCount = rawMarker.startsWith("-") ? rawMarker.length : 1;
      const level = Math.min(3, dashCount > 1 ? dashCount : Math.floor(leadingSpaces / 2) + 1);
      const marker = level === 1 ? "•" : level === 2 ? "◦" : "▪";
      out.push(
        h.div.key(`${keyPrefix}:b:${i}`).class(`note-bullet lvl-${level}`).children(
          h.span.class("note-bullet-dot").attr("aria-hidden", "true").children(marker),
          h.span.class("note-bullet-text").children(...renderNoteInlineSegments(h, bullet[3], `${keyPrefix}:l:${i}`)),
        ),
      );
    } else {
      out.push(
        h.p.key(`${keyPrefix}:p:${i}`).class("note-para").children(...renderNoteInlineSegments(h, line.trim(), `${keyPrefix}:l:${i}`)),
      );
    }
  }
  return out;
}

export function renderInlineNote(
  h: Html.H<Msg>,
  text: string,
  tags: readonly string[],
  computedTags?: readonly string[],
) {
  const computedSet = new Set((computedTags ?? []).map((t) => t.toLowerCase()));
  const tagButtons = tags.map((t) => {
    const isAuto = computedSet.has(t.toLowerCase());
    return h.button
      .key(`tg:${t}`)
      .class("tag-inline", isAuto && "is-auto")
      .attr("type", "button")
      .attr("title", isAuto ? `Auto-tagged by rule — click to query ${t}` : `Click to query ${t}`)
      .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${t}` }))
      .children(t);
  });
  if (hasRichNoteBulletsOrLines(text)) {
    return h.div.class("note-text is-rich").children(
      ...renderNoteRichLines(h, text, "ir"),
      tagButtons.length > 0 ? h.div.class("note-inline-tags").children(...tagButtons) : null,
    );
  }
  const parts = renderNoteInlineSegments(h, text, "ir");
  return h.span.class("note-text").children(...parts, ...tagButtons);
}
