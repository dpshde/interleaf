/**
 * Pure, deterministic typographic layout & auto-pagination engine for Interleaf's Note Engraver.
 *
 * - Works identically with real Canvas 2D `measureText` in the browser and a deterministic
 *   metric measurer in headless Node/Bun tests.
 * - Handles both:
 *   1. Single-note leaf cards (with binary-searched editorial type scale on fixed shapes,
 *      natural auto-height on `Fit`, and graceful multi-card continuation if exceptionally long).
 *   2. Full-chapter study notes (`Fit` = one continuous interleaved broadsheet; fixed shapes
 *      `4:5`, `1:1`, `Story`, `Slide` = auto-paginated numbered carousel deck `01 / N`).
 */

import { formatActorDisplay } from "../core/actor-display";
import { humanRefLabel, parseRef } from "../core/bible";
import { splitNoteEmphasis } from "../core/highlight";
import type { MarkStyle } from "../core/parser";
import {
  formatNoteProvenance,
  SHAPE_SPECS,
  type EngraveFont,
  type EngraveNoteEntry,
  type EngraveOptions,
  type EngraveScriptureVerse,
  type EngraveSourceData,
} from "./model";

export interface FontStyleSpec {
  readonly family: "serif" | "ui" | "mono";
  readonly size: number;
  readonly weight: 400 | 500 | 600 | 700;
  readonly italic?: boolean;
}

export type TextMeasurer = (text: string, font: FontStyleSpec) => number;

/** Deterministic fallback measurer for headless testing & SSR. */
export const fallbackTextMeasurer: TextMeasurer = (text, font) => {
  const baseFactor =
    font.family === "mono"
      ? 0.61
      : font.family === "ui"
        ? font.weight >= 600
          ? 0.54
          : 0.50
        : font.italic
          ? 0.49
          : font.weight >= 600
            ? 0.53
            : 0.49;
  let width = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === " ") width += font.size * 0.27;
    else if (/[ilI1.,;:'’‘|!]/.test(ch)) width += font.size * (baseFactor * 0.52);
    else if (/[mwMW@]/.test(ch)) width += font.size * (baseFactor * 1.42);
    else if (/[A-Z]/.test(ch)) width += font.size * (baseFactor * 1.15);
    else width += font.size * baseFactor;
  }
  return width;
};

/** Resolves CSS font-family stack for Canvas 2D rendering. */
export function resolveFontFamilyCss(
  role: "serif" | "ui" | "mono",
  readingFont: EngraveFont,
): string {
  if (role === "mono") {
    return '"Helix Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  }
  if (role === "ui") {
    return '"Source Sans 3", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  }
  switch (readingFont) {
    case "literata":
      return '"Literata", "Newsreader", Georgia, serif';
    case "sans":
      return '"Source Sans 3", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    case "newsreader":
    default:
      return '"Newsreader", Georgia, "Times New Roman", serif';
  }
}

export interface InlineRun {
  readonly text: string;
  readonly kind: "plain" | "ref" | "strongs" | "verseNum";
  readonly highlight?: MarkStyle | null;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly width: number;
}

export interface WrappedLine {
  readonly runs: readonly InlineRun[];
  readonly width: number;
}

export interface ParsedNoteBlock {
  readonly kind: "para" | "bullet";
  readonly level: 0 | 1 | 2 | 3;
  readonly text: string;
}

export type CardElement =
  | {
      readonly kind: "eyebrow";
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly rightText?: string;
      readonly rightX?: number;
      readonly size: number;
    }
  | {
      readonly kind: "title";
      readonly x: number;
      readonly y: number;
      readonly lines: readonly WrappedLine[];
      readonly size: number;
      readonly lineHeight: number;
      readonly accent?: boolean;
    }
  | {
      readonly kind: "subtitle";
      readonly x: number;
      readonly y: number;
      readonly lines: readonly WrappedLine[];
      readonly size: number;
      readonly lineHeight: number;
    }
  | {
      readonly kind: "rule";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly thickness: number;
      readonly tone: "accent" | "hairline";
      readonly accentTickWidth?: number;
    }
  | {
      readonly kind: "scripture";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly barX: number;
      readonly lines: readonly WrappedLine[];
      readonly size: number;
      readonly lineHeight: number;
      readonly trLabel: string;
      readonly trY: number;
    }
  | {
      readonly kind: "noteHead";
      readonly x: number;
      readonly y: number;
      readonly refLabel: string;
      readonly canonRef: string;
      readonly rightX: number;
      readonly size: number;
      readonly continuation?: boolean;
    }
  | {
      readonly kind: "noteLines";
      readonly x: number;
      readonly y: number;
      readonly lines: readonly WrappedLine[];
      readonly size: number;
      readonly lineHeight: number;
      readonly bulletMarker?: string;
      readonly bulletX?: number;
    }
  | {
      readonly kind: "metaRow";
      readonly x: number;
      readonly y: number;
      readonly maxWidth: number;
      readonly tags: readonly string[];
      readonly authorText: string | null;
      readonly dateText: string | null;
      readonly aiBadge: { readonly label: string; readonly verified: boolean } | null;
      readonly size: number;
    };

export interface CardFooter {
  readonly ruleY: number;
  readonly baselineY: number;
  readonly leftText: string;
  readonly rightText: string;
  readonly folioText: string | null;
}

export interface CardSlideLayout {
  readonly index: number;
  readonly total: number;
  readonly width: number;
  readonly height: number;
  readonly paddingX: number;
  readonly paddingY: number;
  readonly label: string;
  readonly isCover: boolean;
  readonly elements: readonly CardElement[];
  readonly footer: CardFooter;
}

export interface EngraveDeckLayout {
  readonly slides: readonly CardSlideLayout[];
  readonly noteCount: number;
}

/** Splits raw Interleaf note text into structured paragraphs and nested outline bullets. */
export function parseNoteBlocks(text: string): ParsedNoteBlock[] {
  const out: ParsedNoteBlock[] = [];
  const rawLines = text.replace(/\r\n/g, "\n").split("\n");
  for (const raw of rawLines) {
    if (!raw.trim()) continue;
    const bulletMatch = raw.match(/^(\s*)(-{1,3}|\*)\s+(.*)$/);
    if (bulletMatch) {
      const leadingSpaces = bulletMatch[1].length;
      const marker = bulletMatch[2];
      const level =
        marker === "*"
          ? 1
          : Math.min(3, marker.length > 1 ? marker.length : Math.floor(leadingSpaces / 2) + 1);
      out.push({
        kind: "bullet",
        level: level as 1 | 2 | 3,
        text: bulletMatch[3].trim(),
      });
    } else {
      out.push({
        kind: "para",
        level: 0,
        text: raw.trim(),
      });
    }
  }
  return out;
}

/** Tokenizes inline `[[REF]]` links, Strong's codes, and `*italic*` / `**bold**` emphasis inside note prose. */
export function tokenizeNoteInline(
  raw: string,
): Array<{
  readonly text: string;
  readonly kind: "plain" | "ref" | "strongs";
  readonly bold?: boolean;
  readonly italic?: boolean;
}> {
  const out: Array<{ text: string; kind: "plain" | "ref" | "strongs"; bold?: boolean; italic?: boolean }> = [];
  const re = /\[\[([^\]]+)\]\]|\b([GH]\d{1,5})\b/g;
  for (const seg of splitNoteEmphasis(raw)) {
    if (seg.kind === "marker") continue;
    const bold = seg.kind === "bold" || seg.kind === "bold-italic" ? true : undefined;
    const italic = seg.kind === "italic" || seg.kind === "bold-italic" ? true : undefined;
    const chunk = seg.text;
    let cursor = 0;
    let m: RegExpExecArray | null;
    re.lastIndex = 0;
    while ((m = re.exec(chunk)) !== null) {
      if (m.index > cursor) {
        out.push({ text: chunk.slice(cursor, m.index), kind: "plain", bold, italic });
      }
      if (m[1]) {
        const inner = m[1].trim();
        const parsed = parseRef(inner);
        out.push({ text: parsed ? humanRefLabel(parsed.canonical) : inner, kind: "ref", bold, italic });
      } else if (m[2]) {
        out.push({ text: m[2].toUpperCase(), kind: "strongs", bold, italic });
      }
      cursor = m.index + m[0].length;
    }
    if (cursor < chunk.length) {
      out.push({ text: chunk.slice(cursor), kind: "plain", bold, italic });
    }
  }
  return out.length > 0 ? out : [{ text: raw, kind: "plain" }];
}

interface WordToken {
  readonly text: string;
  readonly kind: InlineRun["kind"];
  readonly highlight?: MarkStyle | null;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly spaceBefore: boolean;
}

function measureRun(
  text: string,
  kind: InlineRun["kind"],
  baseFont: FontStyleSpec,
  measure: TextMeasurer,
  bold?: boolean,
  italic?: boolean,
): number {
  if (kind === "ref" || kind === "strongs") {
    return measure(text, { family: "mono", size: baseFont.size * 0.84, weight: 500 });
  }
  if (kind === "verseNum") {
    return measure(text, { family: "mono", size: Math.max(9.5, baseFont.size * 0.64), weight: 600 });
  }
  if (bold || italic) {
    return measure(text, {
      ...baseFont,
      weight: bold ? (baseFont.weight >= 600 ? 700 : 600) : baseFont.weight,
      italic: italic || baseFont.italic,
    });
  }
  return measure(text, baseFont);
}

/** Wraps mixed inline tokens (prose, `[[REF]]`, Strong's, highlights, verse numbers) cleanly to `maxWidth`. */
function wrapTokens(
  tokens: readonly WordToken[],
  maxWidth: number,
  baseFont: FontStyleSpec,
  measure: TextMeasurer,
): WrappedLine[] {
  const spaceW = measure(" ", baseFont);
  const lines: WrappedLine[] = [];
  let currentRuns: InlineRun[] = [];
  let currentWidth = 0;

  const flush = () => {
    if (currentRuns.length === 0) return;
    lines.push({ runs: currentRuns, width: currentWidth });
    currentRuns = [];
    currentWidth = 0;
  };

  for (const tok of tokens) {
    const w = measureRun(tok.text, tok.kind, baseFont, measure, tok.bold, tok.italic);
    const needSpace = tok.spaceBefore && currentRuns.length > 0;
    const addW = (needSpace ? spaceW : 0) + w;

    if (currentRuns.length > 0 && currentWidth + addW > maxWidth + 0.5) {
      flush();
    }

    const emitSpace = tok.spaceBefore && currentRuns.length > 0;
    if (emitSpace) {
      const prev = currentRuns[currentRuns.length - 1];
      if (
        prev &&
        prev.kind === "plain" &&
        tok.kind === "plain" &&
        prev.highlight === tok.highlight &&
        Boolean(prev.bold) === Boolean(tok.bold) &&
        Boolean(prev.italic) === Boolean(tok.italic)
      ) {
        currentRuns[currentRuns.length - 1] = {
          ...prev,
          text: `${prev.text} ${tok.text}`,
          width: prev.width + spaceW + w,
        };
        currentWidth += spaceW + w;
        continue;
      }
      currentRuns.push({
        text: " ",
        kind: "plain",
        highlight: prev?.highlight && prev.highlight === tok.highlight ? tok.highlight : null,
        width: spaceW,
      });
      currentWidth += spaceW;
    }

    // Hard-break an individual word wider than maxWidth so nothing ever overflows
    if (currentRuns.length === 0 && w > maxWidth && tok.text.length > 4) {
      let chunk = "";
      for (const ch of tok.text) {
        const next = chunk + ch;
        if (chunk.length > 0 && measureRun(next, tok.kind, baseFont, measure, tok.bold, tok.italic) > maxWidth) {
          const cw = measureRun(chunk, tok.kind, baseFont, measure, tok.bold, tok.italic);
          lines.push({
            runs: [{ text: chunk, kind: tok.kind, highlight: tok.highlight ?? null, bold: tok.bold, italic: tok.italic, width: cw }],
            width: cw,
          });
          chunk = ch;
        } else {
          chunk = next;
        }
      }
      if (chunk) {
        const cw = measureRun(chunk, tok.kind, baseFont, measure, tok.bold, tok.italic);
        currentRuns.push({ text: chunk, kind: tok.kind, highlight: tok.highlight ?? null, bold: tok.bold, italic: tok.italic, width: cw });
        currentWidth = cw;
      }
      continue;
    }

    const prev = currentRuns[currentRuns.length - 1];
    if (
      !emitSpace &&
      prev &&
      prev.kind === tok.kind &&
      prev.kind === "plain" &&
      prev.highlight === tok.highlight &&
      Boolean(prev.bold) === Boolean(tok.bold) &&
      Boolean(prev.italic) === Boolean(tok.italic)
    ) {
      currentRuns[currentRuns.length - 1] = {
        ...prev,
        text: prev.text + tok.text,
        width: prev.width + w,
      };
    } else {
      currentRuns.push({
        text: tok.text,
        kind: tok.kind,
        highlight: tok.highlight ?? null,
        bold: tok.bold,
        italic: tok.italic,
        width: w,
      });
    }
    currentWidth += w;
  }

  flush();
  return lines;
}

function wrapNoteParagraph(
  text: string,
  maxWidth: number,
  baseFont: FontStyleSpec,
  measure: TextMeasurer,
): WrappedLine[] {
  const segs = tokenizeNoteInline(text);
  const words: WordToken[] = [];
  let pendingSpace = false;

  for (const seg of segs) {
    if (seg.kind !== "plain") {
      words.push({ text: seg.text, kind: seg.kind, bold: seg.bold, italic: seg.italic, spaceBefore: pendingSpace });
      pendingSpace = false;
      continue;
    }
    const parts = seg.text.split(/(\s+)/);
    for (const part of parts) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        pendingSpace = true;
      } else {
        words.push({ text: part, kind: "plain", bold: seg.bold, italic: seg.italic, spaceBefore: pendingSpace });
        pendingSpace = false;
      }
    }
  }
  return wrapTokens(words, maxWidth, baseFont, measure);
}

function wrapPlainText(
  text: string,
  maxWidth: number,
  font: FontStyleSpec,
  measure: TextMeasurer,
): WrappedLine[] {
  const words: WordToken[] = text
    .split(/\s+/)
    .filter(Boolean)
    .map((w, idx) => ({ text: w, kind: "plain", spaceBefore: idx > 0 }));
  return wrapTokens(words, maxWidth, font, measure);
}

function buildScriptureTokens(
  verses: readonly EngraveScriptureVerse[],
  truncatedCount: number,
): WordToken[] {
  const tokens: WordToken[] = [];
  const showVerseNums = verses.length > 1;

  for (let vIdx = 0; vIdx < verses.length; vIdx++) {
    const v = verses[vIdx];
    if (showVerseNums) {
      tokens.push({
        text: `${v.verse}`,
        kind: "verseNum",
        spaceBefore: vIdx > 0,
      });
    }

    // Split verse text into highlight segments
    const segs: Array<{ text: string; style: MarkStyle | null }> = [];
    let cursor = 0;
    for (const sp of v.spans) {
      if (sp.start > cursor) {
        segs.push({ text: v.text.slice(cursor, sp.start), style: v.wholeStyle });
      }
      segs.push({ text: v.text.slice(sp.start, sp.end), style: sp.style });
      cursor = sp.end;
    }
    if (cursor < v.text.length) {
      segs.push({ text: v.text.slice(cursor), style: v.wholeStyle });
    }

    let pendingSpace = !showVerseNums && vIdx > 0;
    let afterVerseNum = showVerseNums;
    for (const seg of segs) {
      const parts = seg.text.split(/(\s+)/);
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) {
          pendingSpace = true;
        } else {
          tokens.push({
            text: part,
            kind: "plain",
            highlight: seg.style,
            spaceBefore: pendingSpace || afterVerseNum,
          });
          pendingSpace = false;
          afterVerseNum = false;
        }
      }
    }
  }

  if (truncatedCount > 0) {
    tokens.push({ text: "…", kind: "plain", spaceBefore: true });
  }
  return tokens;
}

function bulletIndentPx(level: number, noteSize: number): number {
  const base = Math.max(16, Math.round(noteSize * 1.18));
  const step = Math.max(14, Math.round(noteSize * 0.92));
  return base + Math.max(0, level - 1) * step;
}

function bulletMarkerOffsetPx(noteSize: number): number {
  return Math.max(14, Math.round(noteSize * 1.08));
}

function bulletSymbol(level: number): string {
  if (level <= 1) return "–";
  if (level === 2) return "·";
  return "▪";
}

function formatFolio(index: number, total: number): string | null {
  if (total <= 1) return null;
  return `${String(index + 1).padStart(2, "0")} / ${String(total).padStart(2, "0")}`;
}

interface MeasuredNoteUnit {
  readonly entry: EngraveNoteEntry;
  readonly scriptureLines: readonly WrappedLine[];
  readonly scriptureSize: number;
  readonly scriptureLineHeight: number;
  readonly scriptureHeight: number;
  readonly trLabel: string;
  readonly blocks: readonly {
    readonly kind: "para" | "bullet";
    readonly level: number;
    readonly indent: number;
    readonly lines: readonly WrappedLine[];
  }[];
  readonly noteSize: number;
  readonly noteLineHeight: number;
  readonly meta: {
    readonly tags: readonly string[];
    readonly authorText: string | null;
    readonly dateText: string | null;
    readonly aiBadge: { readonly label: string; readonly verified: boolean } | null;
    readonly height: number;
  };
  readonly headerHeight: number;
  readonly totalHeight: number;
}

function measureNoteUnit(params: {
  readonly entry: EngraveNoteEntry;
  readonly contentWidth: number;
  readonly noteSize: number;
  readonly showHead: boolean;
  readonly showScripture: boolean;
  readonly showTags: boolean;
  readonly showAuthor: boolean;
  readonly headerBy: string | null;
  readonly headerDate: string | null;
  readonly measure: TextMeasurer;
}): MeasuredNoteUnit {
  const {
    entry,
    contentWidth,
    noteSize,
    showHead,
    showScripture,
    showTags,
    showAuthor,
    headerBy,
    headerDate,
    measure,
  } = params;

  const noteLineHeight = noteSize * (noteSize >= 24 ? 1.42 : noteSize >= 18 ? 1.50 : 1.54);
  const noteFont: FontStyleSpec = { family: "serif", size: noteSize, weight: 400 };
  const headHeight = showHead ? Math.round(noteSize * 1.45) + 8 : 0;

  let scriptureLines: WrappedLine[] = [];
  let scriptureSize = Math.max(12.5, Math.min(18, noteSize * 0.86));
  let scriptureLineHeight = scriptureSize * 1.54;
  let scriptureHeight = 0;
  const trLabel =
    entry.truncatedVerseCount > 0
      ? `${entry.translation} · +${entry.truncatedVerseCount} more`
      : entry.translation;

  if (showScripture && entry.verses.length > 0) {
    const quoteTokens = buildScriptureTokens(entry.verses, entry.truncatedVerseCount);
    const quoteFont: FontStyleSpec = { family: "serif", size: scriptureSize, weight: 400, italic: true };
    const innerWidth = Math.max(120, contentWidth - 28);
    scriptureLines = wrapTokens(quoteTokens, innerWidth, quoteFont, measure);
    scriptureHeight = 12 + scriptureLines.length * scriptureLineHeight + 18 + 10;
  }

  const parsedBlocks = parseNoteBlocks(entry.text);
  const blocks: Array<{ kind: "para" | "bullet"; level: number; indent: number; lines: WrappedLine[] }> = [];
  let bodyHeight = 0;
  for (let i = 0; i < parsedBlocks.length; i++) {
    const b = parsedBlocks[i];
    const indent = b.kind === "bullet" ? bulletIndentPx(b.level, noteSize) : 0;
    const lines = wrapNoteParagraph(b.text, Math.max(120, contentWidth - indent), noteFont, measure);
    blocks.push({ kind: b.kind, level: b.level, indent, lines });
    bodyHeight += lines.length * noteLineHeight;
    if (i < parsedBlocks.length - 1) {
      bodyHeight += b.kind === "bullet" ? noteSize * 0.34 : noteSize * 0.5;
    }
  }

  const prov = formatNoteProvenance(entry.blame, headerBy, headerDate, showAuthor);
  const visibleTags = showTags ? entry.tags : [];
  const hasMeta =
    visibleTags.length > 0 ||
    Boolean(prov.aiBadge) ||
    Boolean(prov.authorText && showHead) ||
    Boolean(prov.dateText && showHead);
  const metaHeight = hasMeta ? 26 : 0;

  const totalHeight =
    headHeight +
    (scriptureHeight > 0 ? scriptureHeight + 14 : 0) +
    bodyHeight +
    (metaHeight > 0 ? 10 + metaHeight : 0);

  return {
    entry,
    scriptureLines,
    scriptureSize,
    scriptureLineHeight,
    scriptureHeight,
    trLabel,
    blocks,
    noteSize,
    noteLineHeight,
    meta: {
      tags: visibleTags,
      authorText: showHead ? prov.authorText : null,
      dateText: showHead ? prov.dateText : null,
      aiBadge: prov.aiBadge,
      height: metaHeight,
    },
    headerHeight: headHeight,
    totalHeight,
  };
}

function emitMeasuredNoteUnit(
  unit: MeasuredNoteUnit,
  x: number,
  startY: number,
  contentWidth: number,
  showHead: boolean,
  continuation = false,
): { readonly elements: CardElement[]; readonly endY: number } {
  const elements: CardElement[] = [];
  let y = startY;

  if (showHead) {
    const headSize = Math.max(13.5, Math.min(18, unit.noteSize * 1.02));
    elements.push({
      kind: "noteHead",
      x,
      y: y + headSize,
      refLabel: unit.entry.refLabel,
      canonRef: `@${unit.entry.ref}`,
      rightX: x + contentWidth,
      size: headSize,
      continuation,
    });
    y += unit.headerHeight;
  }

  if (unit.scriptureLines.length > 0 && unit.scriptureHeight > 0) {
    elements.push({
      kind: "scripture",
      x,
      y,
      width: contentWidth,
      height: unit.scriptureHeight,
      barX: x,
      lines: unit.scriptureLines,
      size: unit.scriptureSize,
      lineHeight: unit.scriptureLineHeight,
      trLabel: unit.trLabel,
      trY: y + 12 + unit.scriptureLines.length * unit.scriptureLineHeight + 13,
    });
    y += unit.scriptureHeight + 14;
  }

  for (let i = 0; i < unit.blocks.length; i++) {
    const b = unit.blocks[i];
    elements.push({
      kind: "noteLines",
      x: x + b.indent,
      y,
      lines: b.lines,
      size: unit.noteSize,
      lineHeight: unit.noteLineHeight,
      bulletMarker: b.kind === "bullet" ? bulletSymbol(b.level) : undefined,
      bulletX:
        b.kind === "bullet"
          ? x + Math.max(0, b.indent - bulletMarkerOffsetPx(unit.noteSize))
          : undefined,
    });
    y += b.lines.length * unit.noteLineHeight;
    if (i < unit.blocks.length - 1) {
      y += b.kind === "bullet" ? unit.noteSize * 0.34 : unit.noteSize * 0.5;
    }
  }

  if (unit.meta.height > 0) {
    y += 10;
    elements.push({
      kind: "metaRow",
      x,
      y: y + 14,
      maxWidth: contentWidth,
      tags: unit.meta.tags,
      authorText: unit.meta.authorText,
      dateText: unit.meta.dateText,
      aiBadge: unit.meta.aiBadge,
      size: 11.5,
    });
    y += unit.meta.height;
  }

  return { elements, endY: y };
}

function buildFooterLeft(data: EngraveSourceData, options: EngraveOptions, note?: EngraveNoteEntry): string {
  const parts: string[] = [];
  if (note) {
    const prov = formatNoteProvenance(note.blame, data.headerBy, data.headerDate, options.showAuthor);
    if (prov.authorText) parts.push(prov.authorText);
    if (prov.dateText) parts.push(prov.dateText);
  } else if (options.showAuthor) {
    if (data.headerBy && !data.headerBy.startsWith("ai:")) {
      parts.push(formatActorDisplay(data.headerBy));
    }
    if (data.headerDate) parts.push(data.headerDate);
  }
  return parts.join(" · ");
}

// =========================================================================
// MODE 0 — STANDALONE VERSE / PASSAGE LAYOUT (ZERO-NOTES DEFAULT & PASSAGE MODE)
// =========================================================================

function translationFullName(tr: EngraveSourceData["translation"]): string {
  return tr === "KJV" ? "KING JAMES VERSION" : "BEREAN STANDARD BIBLE";
}

function layoutPassageCard(
  data: EngraveSourceData,
  options: EngraveOptions,
  measure: TextMeasurer,
): EngraveDeckLayout {
  const passage = data.selectedPassage;
  const spec = SHAPE_SPECS[options.shape];
  const width = spec.width;
  const isSlide = options.shape === "slide";
  const paddingX = isSlide ? 68 : 50;
  const paddingY = isSlide ? 44 : 46;
  const contentWidth = width - paddingX * 2;
  const footerHeight = 46;

  if (!passage || passage.verses.length === 0) {
    const h = spec.height ?? 440;
    return {
      noteCount: 0,
      slides: [
        {
          index: 0,
          total: 1,
          width,
          height: h,
          paddingX,
          paddingY,
          label: data.chapterLabel,
          isCover: false,
          elements: [
            {
              kind: "eyebrow",
              x: paddingX,
              y: paddingY + 12,
              text: translationFullName(data.translation),
              size: 10.5,
            },
            {
              kind: "title",
              x: paddingX,
              y: paddingY + 28,
              lines: wrapPlainText(
                data.chapterLabel,
                contentWidth,
                { family: "serif", size: 28, weight: 600 },
                measure,
              ),
              size: 28,
              lineHeight: 33,
            },
            {
              kind: "subtitle",
              x: paddingX,
              y: paddingY + 76,
              lines: wrapPlainText(
                "Loading Scripture text for this chapter…",
                contentWidth,
                { family: "serif", size: 17, weight: 400 },
                measure,
              ),
              size: 17,
              lineHeight: 26,
            },
          ],
          footer: {
            ruleY: h - paddingY - 26,
            baselineY: h - paddingY - 4,
            leftText: data.translation,
            rightText: "INTERLEAF",
            folioText: null,
          },
        },
      ],
    };
  }

  const quoteTokens = buildScriptureTokens(passage.verses, passage.truncatedVerseCount);
  const citeSize = isSlide ? 23 : 22;
  const citeLines = wrapPlainText(
    passage.refLabel,
    contentWidth,
    { family: "serif", size: citeSize, weight: 600 },
    measure,
  );
  const citeLineH = citeSize * 1.18;
  const eyebrowBlockH = 30;
  const citationBlockH = 22 + 16 + citeLines.length * citeLineH;

  const measurePassageAt = (verseSize: number) => {
    const lineHeight = verseSize * (verseSize >= 24 ? 1.46 : verseSize >= 18 ? 1.52 : 1.56);
    const lines = wrapTokens(
      quoteTokens,
      contentWidth,
      { family: "serif", size: verseSize, weight: 400 },
      measure,
    );
    return {
      verseSize,
      lineHeight,
      lines,
      totalHeight: eyebrowBlockH + lines.length * lineHeight + citationBlockH,
    };
  };

  let chosen: ReturnType<typeof measurePassageAt>;
  let height: number;
  let topY: number;

  if (spec.height === null) {
    const verseSize = 21.5;
    chosen = measurePassageAt(verseSize);
    const minH = 440;
    const rawH = Math.ceil(paddingY * 2 + chosen.totalHeight + footerHeight + 24);
    height = Math.max(minH, rawH);
    const extraSlack = Math.max(0, height - rawH);
    topY = paddingY + Math.round(extraSlack * 0.4);
  } else {
    height = spec.height;
    const availableH = height - paddingY * 2 - footerHeight - 16;
    const minSize = isSlide ? 12.5 : 12;
    const maxSize = isSlide ? 27 : 29;
    let lo = minSize;
    let hi = maxSize;
    let best = measurePassageAt(minSize);
    for (let iter = 0; iter < 14; iter++) {
      const mid = (lo + hi) / 2;
      const cand = measurePassageAt(mid);
      if (cand.totalHeight <= availableH) {
        best = cand;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    chosen = best;
    const slack = Math.max(0, availableH - chosen.totalHeight);
    topY = paddingY + Math.round(slack * 0.42);
  }

  const verseY = topY + eyebrowBlockH;
  const ruleY = verseY + chosen.lines.length * chosen.lineHeight + 22;
  const citeY = ruleY + 16;
  const footerLeft =
    passage.truncatedVerseCount > 0
      ? `${data.translation} · +${passage.truncatedVerseCount} more`
      : data.translation;

  const elements: CardElement[] = [
    {
      kind: "eyebrow",
      x: paddingX,
      y: topY + 10,
      text: translationFullName(data.translation),
      rightText: `@${passage.ref}`,
      rightX: width - paddingX,
      size: 10.5,
    },
    {
      kind: "noteLines",
      x: paddingX,
      y: verseY,
      lines: chosen.lines,
      size: chosen.verseSize,
      lineHeight: chosen.lineHeight,
    },
    {
      kind: "rule",
      x: paddingX,
      y: ruleY,
      width: contentWidth,
      thickness: 1,
      tone: "hairline",
      accentTickWidth: 38,
    },
    {
      kind: "title",
      x: paddingX,
      y: citeY,
      lines: citeLines,
      size: citeSize,
      lineHeight: citeLineH,
      accent: false,
    },
  ];

  return {
    noteCount: 0,
    slides: [
      {
        index: 0,
        total: 1,
        width,
        height,
        paddingX,
        paddingY,
        label: passage.refLabel,
        isCover: false,
        elements,
        footer: {
          ruleY: height - paddingY - 26,
          baselineY: height - paddingY - 4,
          leftText: footerLeft,
          rightText: "INTERLEAF",
          folioText: null,
        },
      },
    ],
  };
}

// =========================================================================
// MODE 1 — SINGLE NOTE LAYOUT
// =========================================================================

function layoutSingleNote(
  data: EngraveSourceData,
  options: EngraveOptions,
  measure: TextMeasurer,
): EngraveDeckLayout {
  const note = data.selectedNote;
  const spec = SHAPE_SPECS[options.shape];
  const width = spec.width;
  const isSlide = options.shape === "slide";
  const paddingX = isSlide ? 64 : 48;
  const paddingY = isSlide ? 44 : 46;
  const contentWidth = width - paddingX * 2;
  const footerHeight = 46;

  if (!note) {
    const h = spec.height ?? 420;
    return {
      noteCount: 0,
      slides: [
        {
          index: 0,
          total: 1,
          width,
          height: h,
          paddingX,
          paddingY,
          label: data.chapterLabel,
          isCover: false,
          elements: [
            {
              kind: "eyebrow",
              x: paddingX,
              y: paddingY + 12,
              text: "INTERLEAF NOTE",
              size: 11,
            },
            {
              kind: "subtitle",
              x: paddingX,
              y: paddingY + 48,
              lines: wrapPlainText(
                "No notes in this study yet. Add a note on any verse or chapter to engrave it.",
                contentWidth,
                { family: "serif", size: 18, weight: 400 },
                measure,
              ),
              size: 18,
              lineHeight: 28,
            },
          ],
          footer: {
            ruleY: h - paddingY - 26,
            baselineY: h - paddingY - 4,
            leftText: data.studyTitle,
            rightText: "INTERLEAF",
            folioText: null,
          },
        },
      ],
    };
  }

  const titleFontSize = isSlide ? 26 : 24;
  const titleLines = wrapPlainText(
    note.refLabel,
    contentWidth - 88,
    { family: "serif", size: titleFontSize, weight: 600 },
    measure,
  );
  const titleLineH = titleFontSize * 1.18;
  const mastheadHeight = 18 + titleLines.length * titleLineH + 22;

  // FIT SHAPE — single vertical card that grows cleanly to the note's natural measure
  if (spec.height === null) {
    const noteSize = 18.5;
    const unit = measureNoteUnit({
      entry: note,
      contentWidth,
      noteSize,
      showHead: false,
      showScripture: options.showScripture,
      showTags: options.showTags,
      showAuthor: options.showAuthor,
      headerBy: data.headerBy,
      headerDate: data.headerDate,
      measure,
    });

    const contentH = mastheadHeight + unit.totalHeight;
    const minH = 440;
    const rawH = Math.ceil(paddingY * 2 + contentH + footerHeight + 18);
    const height = Math.max(minH, rawH);
    const extraSlack = Math.max(0, height - rawH);
    const topY = paddingY + Math.round(extraSlack * 0.38);

    const elements: CardElement[] = [
      {
        kind: "eyebrow",
        x: paddingX,
        y: topY + 10,
        text: data.studyTitle.toUpperCase(),
        rightText: `@${note.ref}`,
        rightX: width - paddingX,
        size: 10.5,
      },
      {
        kind: "title",
        x: paddingX,
        y: topY + 24,
        lines: titleLines,
        size: titleFontSize,
        lineHeight: titleLineH,
        accent: false,
      },
      {
        kind: "rule",
        x: paddingX,
        y: topY + 24 + titleLines.length * titleLineH + 10,
        width: contentWidth,
        thickness: 1,
        tone: "hairline",
        accentTickWidth: 36,
      },
    ];

    const emitted = emitMeasuredNoteUnit(
      unit,
      paddingX,
      topY + mastheadHeight + 6,
      contentWidth,
      false,
    );
    elements.push(...emitted.elements);

    return {
      noteCount: 1,
      slides: [
        {
          index: 0,
          total: 1,
          width,
          height,
          paddingX,
          paddingY,
          label: note.refLabel,
          isCover: false,
          elements,
          footer: {
            ruleY: height - paddingY - 26,
            baselineY: height - paddingY - 4,
            leftText: buildFooterLeft(data, options, note) || data.translation,
            rightText: "INTERLEAF",
            folioText: null,
          },
        },
      ],
    };
  }

  // FIXED SHAPE — binary-search optimal commanding font size so short notes breathe beautifully
  const height = spec.height;
  const availableH = height - paddingY * 2 - footerHeight - mastheadHeight - 16;
  const minNoteSize = isSlide ? 15 : 14;
  const maxNoteSize = isSlide ? 26 : 25;

  let lo = minNoteSize;
  let hi = maxNoteSize;
  let bestUnit: MeasuredNoteUnit | null = null;

  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) / 2;
    const candidate = measureNoteUnit({
      entry: note,
      contentWidth,
      noteSize: mid,
      showHead: false,
      showScripture: options.showScripture,
      showTags: options.showTags,
      showAuthor: options.showAuthor,
      headerBy: data.headerBy,
      headerDate: data.headerDate,
      measure,
    });
    if (candidate.totalHeight <= availableH) {
      bestUnit = candidate;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  // Fits cleanly on one slide!
  if (bestUnit) {
    const slack = Math.max(0, availableH - bestUnit.totalHeight);
    // Optically center slightly above mathematical middle (42% — print convention)
    const topY = paddingY + Math.round(slack * 0.4);
    const elements: CardElement[] = [
      {
        kind: "eyebrow",
        x: paddingX,
        y: topY + 10,
        text: data.studyTitle.toUpperCase(),
        rightText: `@${note.ref}`,
        rightX: width - paddingX,
        size: 10.5,
      },
      {
        kind: "title",
        x: paddingX,
        y: topY + 24,
        lines: titleLines,
        size: titleFontSize,
        lineHeight: titleLineH,
      },
      {
        kind: "rule",
        x: paddingX,
        y: topY + 24 + titleLines.length * titleLineH + 10,
        width: contentWidth,
        thickness: 1,
        tone: "hairline",
        accentTickWidth: 36,
      },
    ];
    const emitted = emitMeasuredNoteUnit(
      bestUnit,
      paddingX,
      topY + mastheadHeight + 6,
      contentWidth,
      false,
    );
    elements.push(...emitted.elements);

    return {
      noteCount: 1,
      slides: [
        {
          index: 0,
          total: 1,
          width,
          height,
          paddingX,
          paddingY,
          label: note.refLabel,
          isCover: false,
          elements,
          footer: {
            ruleY: height - paddingY - 26,
            baselineY: height - paddingY - 4,
            leftText: buildFooterLeft(data, options, note) || data.translation,
            rightText: "INTERLEAF",
            folioText: null,
          },
        },
      ],
    };
  }

  // Exceptionally long single note on a fixed shape -> paginate cleanly into continuation slides!
  return paginateNotesIntoDeck({
    data,
    options,
    measure,
    entries: [note],
    includeCover: false,
    singleNoteMode: true,
  });
}

// =========================================================================
// MODE 2 — FULL CHAPTER NOTES (FIT SHEET + AUTO-PAGINATED DECK)
// =========================================================================

function layoutChapterFitSheet(
  data: EngraveSourceData,
  options: EngraveOptions,
  measure: TextMeasurer,
): EngraveDeckLayout {
  const width = SHAPE_SPECS.fit.width;
  const paddingX = 48;
  const paddingY = 48;
  const contentWidth = width - paddingX * 2;
  const footerHeight = 48;
  const noteSize = 15.5;

  const allEntries = [...data.chapterOverviewNotes, ...data.chapterVerseNotes];
  if (allEntries.length === 0) {
    return layoutEmptyChapter(data, options, measure);
  }

  const elements: CardElement[] = [];
  let y = paddingY;

  // Editorial Chapter Masthead
  const countLabel = `${allEntries.length} ${allEntries.length === 1 ? "NOTE" : "NOTES"}`;
  elements.push({
    kind: "eyebrow",
    x: paddingX,
    y: y + 10,
    text: data.studyTitle.toUpperCase(),
    rightText: countLabel,
    rightX: width - paddingX,
    size: 10.5,
  });
  y += 22;

  const chapTitleSize = 32;
  const chapTitleLines = wrapPlainText(
    data.chapterLabel,
    contentWidth,
    { family: "serif", size: chapTitleSize, weight: 600 },
    measure,
  );
  const chapTitleLH = chapTitleSize * 1.12;
  elements.push({
    kind: "title",
    x: paddingX,
    y,
    lines: chapTitleLines,
    size: chapTitleSize,
    lineHeight: chapTitleLH,
  });
  y += chapTitleLines.length * chapTitleLH + 12;

  // Architectural vermilion fold crease divider under chapter masthead
  elements.push({
    kind: "rule",
    x: paddingX,
    y,
    width: contentWidth,
    thickness: 1.5,
    tone: "accent",
  });
  y += 22;

  // Chapter-level overview notes (set slightly larger as headnotes)
  for (let i = 0; i < data.chapterOverviewNotes.length; i++) {
    const cn = data.chapterOverviewNotes[i];
    const unit = measureNoteUnit({
      entry: cn,
      contentWidth,
      noteSize: noteSize + 1.5,
      showHead: false,
      showScripture: false,
      showTags: options.showTags,
      showAuthor: options.showAuthor,
      headerBy: data.headerBy,
      headerDate: data.headerDate,
      measure,
    });
    const emitted = emitMeasuredNoteUnit(unit, paddingX, y, contentWidth, false);
    elements.push(...emitted.elements);
    y = emitted.endY + 18;

    if (i < data.chapterOverviewNotes.length - 1 || data.chapterVerseNotes.length > 0) {
      elements.push({
        kind: "rule",
        x: paddingX,
        y,
        width: contentWidth,
        thickness: 1,
        tone: "hairline",
      });
      y += 22;
    }
  }

  // Verse-anchored notes in canonical order
  for (let i = 0; i < data.chapterVerseNotes.length; i++) {
    const vn = data.chapterVerseNotes[i];
    const unit = measureNoteUnit({
      entry: vn,
      contentWidth,
      noteSize,
      showHead: true,
      showScripture: options.showScripture,
      showTags: options.showTags,
      showAuthor: options.showAuthor,
      headerBy: data.headerBy,
      headerDate: data.headerDate,
      measure,
    });
    const emitted = emitMeasuredNoteUnit(unit, paddingX, y, contentWidth, true);
    elements.push(...emitted.elements);
    y = emitted.endY;

    if (i < data.chapterVerseNotes.length - 1) {
      y += 18;
      elements.push({
        kind: "rule",
        x: paddingX,
        y,
        width: contentWidth,
        thickness: 1,
        tone: "hairline",
      });
      y += 20;
    }
  }

  const height = Math.max(460, Math.ceil(y + footerHeight + paddingY + 12));
  return {
    noteCount: allEntries.length,
    slides: [
      {
        index: 0,
        total: 1,
        width,
        height,
        paddingX,
        paddingY,
        label: `${data.chapterLabel} · ${allEntries.length} ${allEntries.length === 1 ? "note" : "notes"}`,
        isCover: false,
        elements,
        footer: {
          ruleY: height - paddingY - 26,
          baselineY: height - paddingY - 4,
          leftText: buildFooterLeft(data, options) || `${data.chapterLabel} · ${data.translation}`,
          rightText: "INTERLEAF",
          folioText: null,
        },
      },
    ],
  };
}

function layoutEmptyChapter(
  data: EngraveSourceData,
  options: EngraveOptions,
  measure: TextMeasurer,
): EngraveDeckLayout {
  const spec = SHAPE_SPECS[options.shape];
  const width = spec.width;
  const height = spec.height ?? 440;
  const paddingX = options.shape === "slide" ? 64 : 48;
  const paddingY = options.shape === "slide" ? 44 : 46;
  const contentWidth = width - paddingX * 2;

  return {
    noteCount: 0,
    slides: [
      {
        index: 0,
        total: 1,
        width,
        height,
        paddingX,
        paddingY,
        label: data.chapterLabel,
        isCover: false,
        elements: [
          {
            kind: "eyebrow",
            x: paddingX,
            y: paddingY + 12,
            text: data.studyTitle.toUpperCase(),
            size: 10.5,
          },
          {
            kind: "title",
            x: paddingX,
            y: paddingY + 26,
            lines: wrapPlainText(data.chapterLabel, contentWidth, { family: "serif", size: 28, weight: 600 }, measure),
            size: 28,
            lineHeight: 33,
          },
          {
            kind: "subtitle",
            x: paddingX,
            y: paddingY + 76,
            lines: wrapPlainText(
              `No notes recorded in ${data.chapterLabel} yet. Select another chapter or add a margin note in the reader.`,
              contentWidth,
              { family: "serif", size: 17, weight: 400 },
              measure,
            ),
            size: 17,
            lineHeight: 26,
          },
        ],
        footer: {
          ruleY: height - paddingY - 26,
          baselineY: height - paddingY - 4,
          leftText: buildFooterLeft(data, options) || data.translation,
          rightText: "INTERLEAF",
          folioText: null,
        },
      },
    ],
  };
}

interface PendingSlide {
  readonly label: string;
  readonly isCover: boolean;
  readonly elements: CardElement[];
}

function paginateNotesIntoDeck(params: {
  readonly data: EngraveSourceData;
  readonly options: EngraveOptions;
  readonly measure: TextMeasurer;
  readonly entries: readonly EngraveNoteEntry[];
  readonly includeCover: boolean;
  readonly singleNoteMode?: boolean;
}): EngraveDeckLayout {
  const { data, options, measure, entries, includeCover, singleNoteMode = false } = params;
  const spec = SHAPE_SPECS[options.shape];
  const width = spec.width;
  const height = spec.height ?? 750;
  const isSlide = options.shape === "slide";
  const paddingX = isSlide ? 64 : 48;
  const paddingY = isSlide ? 42 : 46;
  const contentWidth = width - paddingX * 2;
  const footerReserve = 52;
  const bodyBottomLimit = height - paddingY - footerReserve;

  const noteSize = isSlide ? 16 : 15.5;
  const noteLineHeight = noteSize * 1.52;

  const pending: PendingSlide[] = [];

  // Optional Editorial Cover Slide (when chapter has overview notes)
  if (includeCover && data.chapterOverviewNotes.length > 0) {
    const coverEls: CardElement[] = [];
    const totalNotes = data.chapterOverviewNotes.length + entries.length;
    const chapTitleSize = isSlide ? 44 : 42;
    const titleLines = wrapPlainText(
      data.chapterLabel,
      contentWidth,
      { family: "serif", size: chapTitleSize, weight: 600 },
      measure,
    );
    const titleLH = chapTitleSize * 1.08;
    const overviewSize = isSlide ? 19 : 18.5;
    const overviewUnits = data.chapterOverviewNotes.map((cn) =>
      measureNoteUnit({
        entry: cn,
        contentWidth,
        noteSize: overviewSize,
        showHead: false,
        showScripture: false,
        showTags: options.showTags,
        showAuthor: options.showAuthor,
        headerBy: data.headerBy,
        headerDate: data.headerDate,
        measure,
      }),
    );

    const overviewTotalH = overviewUnits.reduce((sum, u, idx) => sum + u.totalHeight + (idx > 0 ? 16 : 0), 0);
    const blockH = 22 + titleLines.length * titleLH + 28 + overviewTotalH;
    const availCoverH = bodyBottomLimit - paddingY;
    const startY = paddingY + Math.max(0, Math.round((availCoverH - blockH) * 0.36));

    let y = startY;
    coverEls.push({
      kind: "eyebrow",
      x: paddingX,
      y: y + 10,
      text: data.studyTitle.toUpperCase(),
      rightText: `${totalNotes} ${totalNotes === 1 ? "NOTE" : "NOTES"}`,
      rightX: width - paddingX,
      size: 10.5,
    });
    y += 24;
    coverEls.push({
      kind: "title",
      x: paddingX,
      y,
      lines: titleLines,
      size: chapTitleSize,
      lineHeight: titleLH,
    });
    y += titleLines.length * titleLH + 14;
    coverEls.push({
      kind: "rule",
      x: paddingX,
      y,
      width: contentWidth,
      thickness: 1.5,
      tone: "accent",
    });
    y += 22;

    for (let i = 0; i < overviewUnits.length; i++) {
      const emitted = emitMeasuredNoteUnit(overviewUnits[i], paddingX, y, contentWidth, false);
      coverEls.push(...emitted.elements);
      y = emitted.endY + 16;
    }

    pending.push({
      label: `${data.chapterLabel} · Overview`,
      isCover: true,
      elements: coverEls,
    });
  }

  // Helper to start a fresh content slide
  const startContentSlide = (isFirstWithoutCover: boolean): { els: CardElement[]; y: number; refs: string[] } => {
    const els: CardElement[] = [];
    let y = paddingY;
    if (isFirstWithoutCover && !singleNoteMode) {
      const totalNotes = entries.length;
      els.push({
        kind: "eyebrow",
        x: paddingX,
        y: y + 10,
        text: data.studyTitle.toUpperCase(),
        rightText: `${totalNotes} ${totalNotes === 1 ? "NOTE" : "NOTES"}`,
        rightX: width - paddingX,
        size: 10.5,
      });
      y += 22;
      const tSize = isSlide ? 26 : 25;
      const tLines = wrapPlainText(
        data.chapterLabel,
        contentWidth,
        { family: "serif", size: tSize, weight: 600 },
        measure,
      );
      els.push({
        kind: "title",
        x: paddingX,
        y,
        lines: tLines,
        size: tSize,
        lineHeight: tSize * 1.14,
      });
      y += tLines.length * (tSize * 1.14) + 10;
      els.push({
        kind: "rule",
        x: paddingX,
        y,
        width: contentWidth,
        thickness: 1.5,
        tone: "accent",
      });
      y += 20;
    } else {
      els.push({
        kind: "eyebrow",
        x: paddingX,
        y: y + 10,
        text: singleNoteMode ? data.studyTitle.toUpperCase() : `${data.chapterLabel.toUpperCase()} · NOTES`,
        rightText: singleNoteMode ? "" : data.studyTitle,
        rightX: width - paddingX,
        size: 10.5,
      });
      y += 20;
      els.push({
        kind: "rule",
        x: paddingX,
        y,
        width: contentWidth,
        thickness: 1,
        tone: "hairline",
        accentTickWidth: 28,
      });
      y += 18;
    }
    return { els, y, refs: [] };
  };

  let cur = entries.length > 0 ? startContentSlide(!includeCover) : null;

  const commitCur = () => {
    if (!cur || cur.refs.length === 0) return;
    const uniqueRefs = [...new Set(cur.refs)];
    const label =
      uniqueRefs.length === 1
        ? uniqueRefs[0]
        : `${uniqueRefs[0]} – ${uniqueRefs[uniqueRefs.length - 1]}`;
    pending.push({
      label,
      isCover: false,
      elements: cur.els,
    });
  };

  for (const entry of entries) {
    if (!cur) cur = startContentSlide(false);

    const unit = measureNoteUnit({
      entry,
      contentWidth,
      noteSize,
      showHead: true,
      showScripture: options.showScripture,
      showTags: options.showTags,
      showAuthor: options.showAuthor,
      headerBy: data.headerBy,
      headerDate: data.headerDate,
      measure,
    });

    const sepH = cur.refs.length > 0 ? 32 : 0;

    // 1. Whole note fits on current slide
    if (cur.y + sepH + unit.totalHeight <= bodyBottomLimit) {
      if (sepH > 0) {
        cur.y += 14;
        cur.els.push({
          kind: "rule",
          x: paddingX,
          y: cur.y,
          width: contentWidth,
          thickness: 1,
          tone: "hairline",
        });
        cur.y += 18;
      }
      const emitted = emitMeasuredNoteUnit(unit, paddingX, cur.y, contentWidth, true);
      cur.els.push(...emitted.elements);
      cur.y = emitted.endY;
      cur.refs.push(entry.refLabel);
      continue;
    }

    // 2. Doesn't fit on current slide; if current slide already has notes, flush it first
    if (cur.refs.length > 0) {
      commitCur();
      cur = startContentSlide(false);
    }

    // Check if whole note now fits on a fresh slide
    if (cur.y + unit.totalHeight <= bodyBottomLimit) {
      const emitted = emitMeasuredNoteUnit(unit, paddingX, cur.y, contentWidth, true);
      cur.els.push(...emitted.elements);
      cur.y = emitted.endY;
      cur.refs.push(entry.refLabel);
      continue;
    }

    // 3. Long note exceeds a single slide -> split line-by-line cleanly across continuation slides
    let continuation = false;
    const emitHead = () => {
      if (!cur) cur = startContentSlide(false);
      const headSize = Math.max(13.5, Math.min(18, noteSize * 1.02));
      cur.els.push({
        kind: "noteHead",
        x: paddingX,
        y: cur.y + headSize,
        refLabel: entry.refLabel,
        canonRef: `@${entry.ref}`,
        rightX: paddingX + contentWidth,
        size: headSize,
        continuation,
      });
      cur.y += unit.headerHeight;
      cur.refs.push(entry.refLabel);
    };

    emitHead();

    // Scripture box on first slide of the split note
    if (unit.scriptureLines.length > 0 && unit.scriptureHeight > 0) {
      if (cur.y + unit.scriptureHeight <= bodyBottomLimit) {
        cur.els.push({
          kind: "scripture",
          x: paddingX,
          y: cur.y,
          width: contentWidth,
          height: unit.scriptureHeight,
          barX: paddingX,
          lines: unit.scriptureLines,
          size: unit.scriptureSize,
          lineHeight: unit.scriptureLineHeight,
          trLabel: unit.trLabel,
          trY: cur.y + 12 + unit.scriptureLines.length * unit.scriptureLineHeight + 13,
        });
        cur.y += unit.scriptureHeight + 14;
      }
    }

    // Emit note blocks line-by-line, breaking onto new slides whenever needed
    for (let bIdx = 0; bIdx < unit.blocks.length; bIdx++) {
      const b = unit.blocks[bIdx];
      let lineCursor = 0;
      while (lineCursor < b.lines.length) {
        const remainingH = bodyBottomLimit - cur.y - (bIdx === unit.blocks.length - 1 ? 0 : 0);
        const maxLinesHere = Math.floor(remainingH / noteLineHeight);
        if (maxLinesHere <= 0) {
          commitCur();
          cur = startContentSlide(false);
          continuation = true;
          emitHead();
          continue;
        }
        const take = Math.max(1, Math.min(maxLinesHere, b.lines.length - lineCursor));
        const chunk = b.lines.slice(lineCursor, lineCursor + take);
        const showBullet = b.kind === "bullet" && lineCursor === 0;
        cur.els.push({
          kind: "noteLines",
          x: paddingX + b.indent,
          y: cur.y,
          lines: chunk,
          size: noteSize,
          lineHeight: noteLineHeight,
          bulletMarker: showBullet ? bulletSymbol(b.level) : undefined,
          bulletX: showBullet
            ? paddingX + Math.max(0, b.indent - bulletMarkerOffsetPx(noteSize))
            : undefined,
        });
        cur.y += chunk.length * noteLineHeight;
        lineCursor += take;
      }
      if (bIdx < unit.blocks.length - 1) {
        cur.y += b.kind === "bullet" ? noteSize * 0.34 : noteSize * 0.5;
      }
    }

    // Meta footer row on final chunk of this note
    if (unit.meta.height > 0) {
      if (cur.y + 10 + unit.meta.height > bodyBottomLimit) {
        commitCur();
        cur = startContentSlide(false);
        continuation = true;
        emitHead();
      }
      cur.y += 10;
      cur.els.push({
        kind: "metaRow",
        x: paddingX,
        y: cur.y + 14,
        maxWidth: contentWidth,
        tags: unit.meta.tags,
        authorText: unit.meta.authorText,
        dateText: unit.meta.dateText,
        aiBadge: unit.meta.aiBadge,
        size: 11.5,
      });
      cur.y += unit.meta.height;
    }
  }

  commitCur();

  const total = pending.length;
  const footerLeft =
    buildFooterLeft(data, options, singleNoteMode ? entries[0] : undefined) ||
    (singleNoteMode ? data.translation : data.chapterLabel);
  const slides: CardSlideLayout[] = pending.map((p, idx) => ({
    index: idx,
    total,
    width,
    height,
    paddingX,
    paddingY,
    label: p.label,
    isCover: p.isCover,
    elements: p.elements,
    footer: {
      ruleY: height - paddingY - 26,
      baselineY: height - paddingY - 4,
      leftText: footerLeft,
      rightText: "INTERLEAF",
      folioText: formatFolio(idx, total),
    },
  }));

  return {
    slides,
    noteCount: data.chapterOverviewNotes.length + entries.length,
  };
}

/** Master layout entry point for Passage, One Note, and Full Chapter Notes modes. */
export function layoutEngravedDeck(
  data: EngraveSourceData,
  options: EngraveOptions,
  measure: TextMeasurer = fallbackTextMeasurer,
): EngraveDeckLayout {
  if (data.mode === "passage") {
    return layoutPassageCard(data, options, measure);
  }
  if (data.mode === "note") {
    if (!data.selectedNote && data.selectedPassage && data.selectedPassage.verses.length > 0) {
      return layoutPassageCard(data, options, measure);
    }
    return layoutSingleNote(data, options, measure);
  }
  const allCount = data.chapterOverviewNotes.length + data.chapterVerseNotes.length;
  if (allCount === 0) {
    if (data.selectedPassage && data.selectedPassage.verses.length > 0) {
      return layoutPassageCard(data, options, measure);
    }
    return layoutEmptyChapter(data, options, measure);
  }
  if (options.shape === "fit") {
    return layoutChapterFitSheet(data, options, measure);
  }
  return paginateNotesIntoDeck({
    data,
    options,
    measure,
    entries: data.chapterVerseNotes,
    includeCover: data.chapterOverviewNotes.length > 0,
  });
}
