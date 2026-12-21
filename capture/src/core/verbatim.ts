import type { BookMeta, InterleafEngine, XrefRel } from "../../../packages/interleaf/index.js";
import { groundSpanOfflineToBsbVerse } from "./bsb-grounding.js";
import { isStandaloneMetadataDateLine, stripNoteDateText } from "./date.js";
import type {
  BsbVerse,
  SourceModality,
  SpanRouteDecision,
  VerbatimSpan,
  ZeroProseSpanPlan,
} from "./types.js";

const XREF_PREFIX_RE =
  /^\s*(?:cf\.?|ct\.?|comp\.?|compare\b|contrast\b|see(?:\s+also)?\b|also\s+see\b|parallel:?|quotes:?|alludes:?|fulfills:?|->|→|=>|<->|↔)/i;

/** Lowercase hex SHA-256 via standard Web Crypto (works in Browser, Cloudflare Workers, and Bun). */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Normalize OCR diacritic noise (e.g. `Phílippians` -> `Philippians`) for ref detection ONLY.
 * Never mutates `rawText`.
 */
function normalizeForRefScan(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\b(cf|ct|of)\.(?=[A-Za-z])/gi, "$1. ");
}

interface RefScanner {
  regex: RegExp;
  aliasToCode: ReadonlyMap<string, string>;
}

const scannerCache = new WeakMap<InterleafEngine, RefScanner>();

function getRefScanner(engine: InterleafEngine): RefScanner {
  const cached = scannerCache.get(engine);
  if (cached) return cached;

  const catalog: readonly BookMeta[] = engine.booksCatalog();
  const aliasToCode = new Map<string, string>();
  const add = (alias: string, code: string) => {
    const clean = alias.trim().toLowerCase().replace(/\s+/g, " ");
    if (clean.length >= 2) aliasToCode.set(clean, code);
  };

  for (const b of catalog) {
    add(b.code, b.code);
    add(b.name, b.code);
    for (const a of b.aliases) add(a, b.code);
    if (b.name.startsWith("1 ")) add(`first ${b.name.slice(2)}`, b.code);
    if (b.name.startsWith("2 ")) add(`second ${b.name.slice(2)}`, b.code);
    if (b.name.startsWith("3 ")) add(`third ${b.name.slice(2)}`, b.code);
  }
  // Common spoken/written shorthand aliases
  add("ps", "PSA");
  add("psa", "PSA");
  add("gen", "GEN");
  add("exod", "EXO");
  add("rom", "ROM");
  add("isa", "ISA");
  add("ezek", "EZK");
  add("1 pet", "1PE");
  add("2 pet", "2PE");
  add("1 cor", "1CO");
  add("2 cor", "2CO");
  add("1 john", "1JN");
  add("2 john", "2JN");
  add("3 john", "3JN");
  add("phil", "PHP");
  add("eph", "EPH");
  add("heb", "HEB");

  const escaped = Array.from(aliasToCode.keys())
    .sort((a, b) => b.length - a.length)
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(
    `\\b(${escaped.join("|")})\\.?\\s+(\\d{1,3})(?:(?:\\s*(?:[-–—]|and|&)\\s*(\\d{1,3})\\b(?!\\s*[:./-]\\s*\\d))|(?:[:.](\\d{1,3})(?:\\s*[-–—]\\s*(\\d{1,3}))?))?\\b`,
    "gi",
  );
  const scanner: RefScanner = { regex: pattern, aliasToCode };
  scannerCache.set(engine, scanner);
  return scanner;
}

/**
 * Scan arbitrary prose for canonical Interleaf references validated against `interleaf-core`'s
 * embedded Paratext `v11n: eng` table (never duplicates verse-count tables).
 */
export function scanCanonicalRefs(text: string, engine: InterleafEngine): string[] {
  const { regex, aliasToCode } = getRefScanner(engine);
  const norm = normalizeForRefScan(text);
  const seen = new Set<string>();
  const out: string[] = [];

  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(norm)) !== null) {
    const bookKey = m[1].toLowerCase().replace(/\s+/g, " ");
    const code = aliasToCode.get(bookKey);
    if (!code) continue;
    const ch = Number.parseInt(m[2], 10);
    const chEnd = m[3] ? Number.parseInt(m[3], 10) : null;
    const v1 = m[4] ? Number.parseInt(m[4], 10) : null;
    const v2 = m[5] ? Number.parseInt(m[5], 10) : null;
    if (ch < 1) continue;
    if (chEnd !== null && chEnd < ch) continue;
    if ((v1 !== null && v1 < 1) || (v2 !== null && v1 !== null && v2 < v1)) continue;

    const rawCandidate =
      chEnd !== null
        ? `${code}.${ch}-${chEnd}`
        : v1 !== null && v2 !== null
          ? `${code}.${ch}.${v1}-${v2}`
          : v1 !== null
            ? `${code}.${ch}.${v1}`
            : `${code}.${ch}`;
    const parsed = engine.parseRef(rawCandidate);
    if (parsed && !seen.has(parsed.canonical)) {
      seen.add(parsed.canonical);
      out.push(parsed.canonical);
    }
  }
  return out;
}

/**
 * Replace validated Scripture references in `text` with spaces (backed by `interleaf-core`'s
 * single-source 85-book catalog) so date scanners never misread chapter/verse ranges like
 * `Luke 12-20` or `1 Samuel 13-14` as calendar dates.
 */
export function maskCanonicalRefs(text: string, engine: InterleafEngine): string {
  const { regex, aliasToCode } = getRefScanner(engine);
  const norm = normalizeForRefScan(text);
  let masked = norm;

  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(norm)) !== null) {
    const bookKey = m[1].toLowerCase().replace(/\s+/g, " ");
    const code = aliasToCode.get(bookKey);
    if (!code) continue;
    const ch = Number.parseInt(m[2], 10);
    const chEnd = m[3] ? Number.parseInt(m[3], 10) : null;
    const v1 = m[4] ? Number.parseInt(m[4], 10) : null;
    const v2 = m[5] ? Number.parseInt(m[5], 10) : null;
    if (ch < 1) continue;
    if (chEnd !== null && chEnd < ch) continue;
    if ((v1 !== null && v1 < 1) || (v2 !== null && v1 !== null && v2 < v1)) continue;

    const rawCandidate =
      chEnd !== null
        ? `${code}.${ch}-${chEnd}`
        : v1 !== null && v2 !== null
          ? `${code}.${ch}.${v1}-${v2}`
          : v1 !== null
            ? `${code}.${ch}.${v1}`
            : `${code}.${ch}`;
    if (engine.parseRef(rawCandidate)) {
      masked = masked.slice(0, m.index) + " ".repeat(m[0].length) + masked.slice(m.index + m[0].length);
    }
  }
  return masked;
}

export function isXrefPrefixLine(text: string): boolean {
  return XREF_PREFIX_RE.test(text);
}

/** Infer canonical Interleaf `XrefRel` from explicit shorthand (`ct.`, `quotes`, `fulfills`, `echoes`, `parallel`). */
export function inferXrefRel(text: string): XrefRel {
  const s = text.trim();
  if (/^(?:ct\.?|contrast(?:s|ing)?\b)/i.test(s) || /\b(?:contrasts?\s+with|unlike|opposite\s+of)\b/i.test(s)) {
    return "contrasts";
  }
  if (/^quotes?\b/i.test(s) || /\b(?:directly\s+quotes?|quoting)\b/i.test(s)) {
    return "quotes";
  }
  if (/^fulfills?\b/i.test(s) || /\b(?:fulfills?|fulfillment\s+of)\b/i.test(s)) {
    return "fulfills";
  }
  if (/^alludes?\b/i.test(s) || /\b(?:alludes?\s+to|echoes?|echoing)\b/i.test(s)) {
    return "alludes";
  }
  if (/^parallel\b/i.test(s) || /\b(?:parallel(?:s|\s+to)?|reminds?\s+me\s+of|just\s+like)\b/i.test(s)) {
    return "parallel";
  }
  return "see";
}

const ABBREV_END_RE =
  /(?:^|\s)(?:cf|v|vv|ch|st|mr|mrs|dr|ps|gen|rom|isa|sam|cor|pet|tim|thess)\.$/i;

const EXPLICIT_VERSE_CUE_RE =
  /\b(?:(?:first|last)\s+verse|verses?|vv?\.?|chapter|ch\.?)\s+(?:of\s+)?\d{1,3}\b/i;

const DIRECT_QUOTE_RE = /["“][^"”]{18,}["”]/;

const CONTINUATION_OPEN_RE =
  /^(?:and|but|so|yet|or|nor|because|however|therefore|instead|otherwise|still|meanwhile|plus|then|hence|thus|this|that|these|those|it|its|it['’]s|he|him|his|she|her|they|them|their|there|here|which|who)\b/i;

const ELLIPTICAL_COMMENTARY_RE =
  /^(?:seems?\s+like|makes?\s+me|feels?\s+like|reminds?\s+me|shows?\s+(?:how|that|us)|means?\s+(?:that)?|kind\s+of|sort\s+of)\b/i;

const UNRESOLVED_SUBJECT_REF_RE =
  /^the\s+[a-z]+\s+(?:that\s+)?(?:he|she|they|it)\b/i;

const BACK_REFERENCE_PHRASE_RE =
  /\b(?:makes?\s+me\s+think\s+(?:this|that)|(?:this|that)\s+even\s+more|(?:shows?|proves?|confirms?)\s+(?:this|that)\b)/i;

/**
 * Determine whether `sentence` depends grammatically or contextually on the preceding
 * sentence in the same paragraph and therefore would lose meaning if split out on its own.
 */
export function isDependentContinuation(sentence: string): boolean {
  const s = sentence.trim();
  if (!s) return false;
  // A sentence introducing a fresh explicit verse cue or a substantive quoted Scripture
  // starts its own self-contained thought (unless it explicitly refers back via "this/that even more").
  if ((EXPLICIT_VERSE_CUE_RE.test(s) || DIRECT_QUOTE_RE.test(s)) && !BACK_REFERENCE_PHRASE_RE.test(s)) {
    return false;
  }
  return (
    CONTINUATION_OPEN_RE.test(s) ||
    ELLIPTICAL_COMMENTARY_RE.test(s) ||
    UNRESOLVED_SUBJECT_REF_RE.test(s) ||
    BACK_REFERENCE_PHRASE_RE.test(s)
  );
}

/**
 * Split a multi-sentence paragraph into exact verbatim, self-contained thought spans:
 * - Never breaks inside quotes (`"It may be that the Lord will work for us. Nothing can hinder..."`).
 * - Splits after closing quotes (`...by few." Next sentence`).
 * - Keeps grammatically dependent follow-up sentences (`"And then ... makes me think this even more."`,
 *   `"The vow that he made..."`, `"Seems like..."`) attached to the thought they depend on,
 *   slicing straight from the original paragraph so 100% of original bytes/spacing stay untouched.
 */
function splitParagraphThoughts(para: string): string[] {
  const rawRanges: Array<{ start: number; end: number; text: string }> = [];
  let start = 0;
  let inDoubleQuote = false;

  const trySplitAt = (endIdx: number): number | null => {
    if (endIdx < para.length && /\s/.test(para[endIdx])) {
      const piece = para.slice(start, endIdx).trim();
      if (piece && !ABBREV_END_RE.test(piece)) {
        let nextStart = endIdx;
        while (nextStart < para.length && /\s/.test(para[nextStart])) nextStart++;
        if (nextStart < para.length && /[A-Z0-9"“‘(]/.test(para[nextStart])) {
          rawRanges.push({ start, end: endIdx, text: piece });
          start = nextStart;
          return nextStart - 1;
        }
      }
    }
    return null;
  };

  for (let i = 0; i < para.length; i++) {
    const ch = para[i];
    if (ch === '"' || ch === "\u201c" || ch === "\u201d") {
      const wasInQuote = inDoubleQuote;
      if (ch === "\u201c") inDoubleQuote = true;
      else if (ch === "\u201d") inDoubleQuote = false;
      else inDoubleQuote = !inDoubleQuote;

      // Closing quote immediately after terminal punctuation (`...by few." Next sentence`)
      if (wasInQuote && !inDoubleQuote && i > start && /[.!?]/.test(para[i - 1])) {
        const jumped = trySplitAt(i + 1);
        if (jumped !== null) i = jumped;
      }
      continue;
    }
    if (inDoubleQuote) continue;
    if (ch === "." || ch === "!" || ch === "?") {
      let endIdx = i + 1;
      while (endIdx < para.length && (para[endIdx] === '"' || para[endIdx] === "\u201d" || para[endIdx] === ")")) {
        if (para[endIdx] === '"' || para[endIdx] === "\u201d") inDoubleQuote = false;
        endIdx++;
      }
      const jumped = trySplitAt(endIdx);
      if (jumped !== null) i = jumped;
    }
  }
  const tail = para.slice(start).trim();
  if (tail) rawRanges.push({ start, end: para.length, text: tail });

  if (rawRanges.length <= 1) return rawRanges.map((r) => r.text);

  // Merge dependent continuation sentences back onto the preceding thought using original slice offsets
  const merged: Array<{ start: number; end: number }> = [{ start: rawRanges[0].start, end: rawRanges[0].end }];
  for (let i = 1; i < rawRanges.length; i++) {
    if (isDependentContinuation(rawRanges[i].text)) {
      merged[merged.length - 1].end = rawRanges[i].end;
    } else {
      merged.push({ start: rawRanges[i].start, end: rawRanges[i].end });
    }
  }
  return merged.map((r) => para.slice(r.start, r.end).trim()).filter((s) => s.length > 0);
}

export interface RawSegmentWithParagraph {
  readonly text: string;
  readonly paragraph: number;
}

const VOICE_PIVOT_RE =
  /\s+(?=(?:oh\s+and|and\s+also|also\s+(?:remember|i['’]?m|note)|on\s+another\s+note)\b)/i;

/**
 * Split voice transcripts or pasted study reflections into exact verbatim, self-contained spans
 * with source paragraph indices (so adjacent reflection sentences stay linked to quoted verses).
 */
export function splitRawSegmentsWithParagraphs(
  text: string,
  mode: "voice" | "lines",
): RawSegmentWithParagraph[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const rawLines = normalized
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const out: RawSegmentWithParagraph[] = [];
  for (let p = 0; p < rawLines.length; p++) {
    const line = rawLines[p];
    const thoughtParts = mode === "voice" || line.length > 150 ? splitParagraphThoughts(line) : [line];
    for (const part of thoughtParts) {
      if (mode === "voice" && part.length > 60) {
        const spokenParts = part.split(VOICE_PIVOT_RE).map((s) => s.trim()).filter(Boolean);
        for (const sp of spokenParts) {
          if (out.length > 0 && sp.split(/\s+/).length < 4) {
            out[out.length - 1] = {
              text: `${out[out.length - 1].text} ${sp}`,
              paragraph: out[out.length - 1].paragraph,
            };
          } else {
            out.push({ text: sp, paragraph: p });
          }
        }
      } else {
        out.push({ text: part, paragraph: p });
      }
    }
  }
  return out;
}

/**
 * Split voice transcripts or pasted study reflections into exact verbatim spans
 * (preserving 100% of wording; splitting long multi-sentence prose paragraphs cleanly
 * so verse-level quotes and thoughts can route to their exact verses).
 */
export function splitRawSegments(text: string, mode: "voice" | "lines"): string[] {
  return splitRawSegmentsWithParagraphs(text, mode).map((s) => s.text);
}

export async function createVerbatimSpans(
  rawLines: readonly string[],
  sourceKind: SourceModality,
  engine: InterleafEngine,
  extras?: readonly Partial<Pick<VerbatimSpan, "page" | "paragraph" | "bbox" | "cropDataUrl" | "confidence">>[],
): Promise<VerbatimSpan[]> {
  const spans: VerbatimSpan[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    const rawText = rawLines[i].trim();
    if (!rawText) continue;
    const sha256 = await sha256Hex(rawText);
    const detectedRefs = scanCanonicalRefs(rawText, engine);
    const ex = extras?.[i];
    spans.push({
      id: spans.length,
      rawText,
      sha256,
      sourceKind,
      detectedRefs,
      ...(ex?.page !== undefined ? { page: ex.page } : {}),
      ...(ex?.paragraph !== undefined ? { paragraph: ex.paragraph } : {}),
      ...(ex?.bbox !== undefined ? { bbox: ex.bbox } : {}),
      ...(ex?.cropDataUrl !== undefined ? { cropDataUrl: ex.cropDataUrl } : {}),
      ...(ex?.confidence !== undefined ? { confidence: ex.confidence } : {}),
    });
  }
  return spans;
}

/**
 * Deterministic zero-AI fallback router (offline / anonymous mode):
 * - Explicit passage headings & reading-context openers set active `@REF`.
 * - Lines prefixed with `cf.` / `->` / `see` containing a canonical ref emit `xref` on the active `@REF`.
 * - When BSB verses are supplied for the active chapter(s), quotes, ordinals ("last verse of 14"),
 *   and distinctive verse phrases are deterministically grounded to their exact verse ref!
 * - Lines with no active `@REF` and no explicit `chapterHint` are cleanly filtered out (`ambiguous_no_clear_ref`).
 */
export function buildDeterministicFallbackPlan(
  spans: readonly VerbatimSpan[],
  engine: InterleafEngine,
  chapterHint?: string | null,
  bsbVerses: readonly BsbVerse[] = [],
): ZeroProseSpanPlan {
  const hintParsed = chapterHint ? engine.parseRef(chapterHint.trim()) : null;
  let activeRef: string | null = hintParsed?.canonical ?? null;
  let lastGrounded: { ref: string; paragraph?: number } | null = null;

  const plan: Record<string, SpanRouteDecision> = {};
  const INTRO_RE = /^(?:i\s+(?:just\s+)?(?:finished|read|was\s+reading|am\s+reading|studied)|reading|notes?\s+(?:on|from)|studying)\b/i;
  const refDateIso = new Date().toISOString().slice(0, 10);
  const maskRefs = (t: string) => maskCanonicalRefs(t, engine);

  for (const sp of spans) {
    const key = `s${sp.id}`;
    const isXrefLine = isXrefPrefixLine(sp.rawText);

    // Filter standalone date / dated-header metadata lines (e.g. "12/20/2026", "Oct 19, 2026 - Morning study")
    // before active-passage attachment so corner dates never leak into `note:` bodies.
    if (
      sp.detectedRefs.length === 0 &&
      !isXrefLine &&
      isStandaloneMetadataDateLine(sp.rawText, { referenceDateIso: refDateIso, maskRefs })
    ) {
      plan[key] = {
        kind: "filter",
        ref: "",
        to_ref: "",
        rel: "see",
        confidence: "high",
        filter_reason: "metadata_date_title",
      };
      continue;
    }

    // Check explicit standalone cross-reference callouts BEFORE heading detection
    // (never let `-> John 3:18` strip `-` and masquerade as a passage heading!).
    if (activeRef && isXrefLine && sp.detectedRefs.length > 0) {
      plan[key] = {
        kind: "xref",
        ref: lastGrounded?.ref ?? activeRef,
        to_ref: sp.detectedRefs[0],
        rel: inferXrefRel(sp.rawText),
        confidence: "high",
        filter_reason: "none",
      };
      continue;
    }

    const strippedHeading = stripNoteDateText(
      sp.rawText.replace(/^#{1,6}\s+/, "").replace(/^[-*]\s+/, "").trim(),
      { referenceDateIso: refDateIso, maskRefs, allowYearlessSlash: true },
    );
    const wordCount = strippedHeading.split(/\s+/).filter(Boolean).length;
    const isSingleSentence = !/[.!?]\s+\S/.test(strippedHeading);
    const looksLikeHeading =
      !isXrefLine &&
      sp.detectedRefs.length === 1 &&
      isSingleSentence &&
      ((strippedHeading.length <= 42 && wordCount <= 6) ||
        (INTRO_RE.test(strippedHeading) && wordCount <= 12));

    if (looksLikeHeading) {
      activeRef = sp.detectedRefs[0];
      lastGrounded = null;
      plan[key] = {
        kind: "header",
        ref: activeRef,
        to_ref: "",
        rel: "see",
        confidence: "high",
        filter_reason: "none",
      };
      continue;
    }

    // Any prose span mentioning an explicit canonical ref establishes context or attaches a companion xref
    if (sp.detectedRefs.length > 0) {
      if (!activeRef) {
        activeRef = sp.detectedRefs[0];
      }
      const prevGroundedRef: string | null = lastGrounded ? lastGrounded.ref : null;
      const groundedRef: string | null =
        bsbVerses.length > 0 && activeRef
          ? groundSpanOfflineToBsbVerse(sp.rawText, activeRef, bsbVerses, null)
          : null;
      const targetRef: string = groundedRef ?? prevGroundedRef ?? activeRef;
      lastGrounded = { ref: targetRef, paragraph: sp.paragraph };
      const cited = sp.detectedRefs.find((r) => r !== targetRef) ?? "";
      plan[key] = {
        kind: "note",
        ref: targetRef,
        to_ref: cited,
        rel: cited ? inferXrefRel(sp.rawText) : "see",
        confidence: "medium",
        filter_reason: "none",
      };
      continue;
    }

    if (activeRef) {
      const prevGrounded = lastGrounded;
      const sameParagraph =
        prevGrounded !== null &&
        sp.paragraph !== undefined &&
        prevGrounded.paragraph !== undefined &&
        sp.paragraph === prevGrounded.paragraph;
      const groundedRef: string | null =
        bsbVerses.length > 0
          ? groundSpanOfflineToBsbVerse(
              sp.rawText,
              activeRef,
              bsbVerses,
              prevGrounded ? { ref: prevGrounded.ref, sameParagraph } : null,
            )
          : null;
      const finalRef: string = groundedRef ?? activeRef;
      lastGrounded = { ref: finalRef, paragraph: sp.paragraph };
      plan[key] = {
        kind: "note",
        ref: finalRef,
        to_ref: "",
        rel: "see",
        confidence: groundedRef ? "high" : hintParsed ? "medium" : "high",
        filter_reason: "none",
      };
    } else {
      plan[key] = {
        kind: "filter",
        ref: "",
        to_ref: "",
        rel: "see",
        confidence: "low",
        filter_reason: "ambiguous_no_clear_ref",
      };
    }
  }
  return plan;
}
