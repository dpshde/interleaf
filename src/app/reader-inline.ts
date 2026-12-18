import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { expandRefToVerses, type Translation, type VerseEntry } from "../core/bible";
import { STRONGS_WORD_PATTERNS } from "../core/omnibox-clauses";
import type { MarkArtifact, MarkStyle } from "../core/parser";
import { demoStudyProvider, STRONGS_BY_CODE, VERSE_BY_REF } from "../demo-provider";
import { Msg, renderNoteInlineSegments } from "./def";

interface TextSpan {
  readonly start: number;
  readonly end: number;
  readonly style: MarkStyle;
  readonly title?: string;
}

function quoteMatchesAnyVerseInRange(mark: MarkArtifact, translation: Translation): boolean {
  if (!mark.quote) return true;
  const q = mark.quote.toLowerCase();
  return expandRefToVerses(mark.ref).some((vr) =>
    (VERSE_BY_REF.get(vr)?.text[translation] ?? "").toLowerCase().includes(q),
  );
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
) {
  const fullText = verse.text[translation];
  const wholeVerseMark = staticMarks.find((m) => m.quote === null);
  const spans: TextSpan[] = [];
  let translationFallbackMark: MarkArtifact | null = null;

  for (const m of staticMarks) {
    if (!m.quote) continue;
    const idx = fullText.toLowerCase().indexOf(m.quote.toLowerCase());
    if (idx !== -1) {
      spans.push({ start: idx, end: idx + m.quote.length, style: m.style });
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
      const qLower = rm.quote.toLowerCase();
      let from = 0;
      while (from < lowerFull.length) {
        const idx = lowerFull.indexOf(qLower, from);
        if (idx === -1) break;
        pushSpan(idx, idx + rm.quote.length, rm.style, rm.ruleName);
        from = idx + rm.quote.length;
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
  if (wrapMark) {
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

export function renderInlineNote(
  h: Html.H<Msg>,
  text: string,
  tags: readonly string[],
  computedTags?: readonly string[],
) {
  const parts = renderNoteInlineSegments(h, text, "ir");
  const computedSet = new Set((computedTags ?? []).map((t) => t.toLowerCase()));
  return h.span.class("note-text").children(
    ...parts,
    ...tags.map((t) => {
      const isAuto = computedSet.has(t.toLowerCase());
      return h.button
        .key(`tg:${t}`)
        .class("tag-inline", isAuto && "is-auto")
        .attr("type", "button")
        .attr("title", isAuto ? `Auto-tagged by rule · click to query ${t}` : `Click to query ${t}`)
        .on("click", Msg.OmniSetQuery({ query: `artifacts where tag = ${t}` }))
        .children(t);
    }),
  );
}
