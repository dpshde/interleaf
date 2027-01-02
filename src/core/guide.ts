import {
  BOOK_BY_CODE,
  BOOKS,
  humanRefLabel,
  parseRef,
  resolveBookCode,
} from "./bible";
import {
  applyInlineInputInSource,
  formatActor,
  MARK_STYLES,
  sanitizeAuthorSlug,
  stampStatementLineDateInSource,
  todayIsoDate,
  type Diagnostic,
  type MarkStyle,
} from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";
import { callGuideQueryWasm, type WasmNormalizedQuery } from "./query";
import { engMaxVerse } from "./wasm-bridge";

const STYLES = MARK_STYLES;

const STYLE_ALIASES: Readonly<Record<string, MarkStyle>> = {
  gold: "gold",
  yellow: "gold",
  amber: "gold",
  cream: "gold",
  sun: "gold",
  blue: "blue",
  cyan: "blue",
  teal: "blue",
  navy: "blue",
  sky: "blue",
  indigo: "blue",
  aqua: "blue",
  green: "green",
  lime: "green",
  mint: "green",
  emerald: "green",
  olive: "green",
  sage: "green",
  pink: "pink",
  red: "pink",
  rose: "pink",
  crimson: "pink",
  magenta: "pink",
  coral: "pink",
  ruby: "pink",
  berry: "pink",
  purple: "purple",
  violet: "purple",
  lavender: "purple",
  plum: "purple",
  lilac: "purple",
  grape: "purple",
  orange: "orange",
  peach: "orange",
  tangerine: "orange",
  apricot: "orange",
  ochre: "orange",
  rust: "orange",
  brown: "orange",
  underline: "underline",
  u: "underline",
  ul: "underline",
  line: "underline",
  under: "underline",
};

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 3) return Math.max(m, n);
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  return prev[n];
}

function closestMatch(input: string, candidates: readonly string[], maxDist = 2): string | null {
  const low = input.toLowerCase();
  if (!low) return null;
  let best: string | null = null;
  let bestDist = maxDist + 1;
  for (const cand of candidates) {
    const cLow = cand.toLowerCase();
    if (cLow === low) return cand;
    const d = editDistance(low, cLow);
    if (d < bestDist) {
      bestDist = d;
      best = cand;
    }
  }
  return bestDist <= maxDist ? best : null;
}

function resolveStyleAlias(raw: string): MarkStyle | null {
  const low = raw.trim().toLowerCase();
  if (!low) return null;
  if (STYLE_ALIASES[low]) return STYLE_ALIASES[low];
  const fuzzy = closestMatch(low, STYLES, 2);
  return fuzzy as MarkStyle | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function defaultTodayIso(): string {
  try {
    return todayIsoDate();
  } catch {
    return "2026-12-16";
  }
}

function shiftIsoDate(iso: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function isValidYmd(y: number, m: number, d: number): boolean {
  return y >= 1900 && y <= 2199 && m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

function resolveNaturalDate(raw: string, todayIso = defaultTodayIso()): string | null {
  const s = raw.trim();
  if (!s) return null;
  const low = s.toLowerCase();
  if (low === "today" || low === "now") return todayIso;
  if (low === "yesterday") return shiftIsoDate(todayIso, -1);

  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (iso) {
    const y = Number(iso[1]);
    const mo = Number(iso[2]);
    const d = Number(iso[3]);
    return isValidYmd(y, mo, d) ? `${y}-${pad2(mo)}-${pad2(d)}` : null;
  }

  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (us) {
    let y = Number(us[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    const mo = Number(us[1]);
    const d = Number(us[2]);
    return isValidYmd(y, mo, d) ? `${y}-${pad2(mo)}-${pad2(d)}` : null;
  }

  const mdy = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i.exec(s);
  if (mdy) {
    const mo = MONTHS[mdy[1].toLowerCase()];
    const d = Number(mdy[2]);
    const y = mdy[3] ? Number(mdy[3]) : Number(todayIso.slice(0, 4));
    return mo && isValidYmd(y, mo, d) ? `${y}-${pad2(mo)}-${pad2(d)}` : null;
  }

  const dmy = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?(?:,?\s+(\d{4}))?$/i.exec(s);
  if (dmy) {
    const d = Number(dmy[1]);
    const mo = MONTHS[dmy[2].toLowerCase()];
    const y = dmy[3] ? Number(dmy[3]) : Number(todayIso.slice(0, 4));
    return mo && isValidYmd(y, mo, d) ? `${y}-${pad2(mo)}-${pad2(d)}` : null;
  }

  return null;
}

function fuzzyResolveBook(rawBook: string): { code: string; name: string } | null {
  const direct = resolveBookCode(rawBook);
  if (direct) {
    const b = BOOK_BY_CODE.get(direct);
    return b ? { code: b.code, name: b.name } : null;
  }
  const low = rawBook.trim().toLowerCase().replace(/\.$/, "");
  if (low.length < 2) return null;

  let best: { code: string; name: string; dist: number } | null = null;
  for (const b of BOOKS) {
    const pool = [b.code.toLowerCase(), b.name.toLowerCase(), ...b.aliases];
    for (const alias of pool) {
      const d = editDistance(low, alias);
      const maxAllowed = low.length <= 3 ? 1 : 2;
      if (d <= maxAllowed && (!best || d < best.dist)) {
        best = { code: b.code, name: b.name, dist: d };
      }
    }
  }
  return best ? { code: best.code, name: best.name } : null;
}

export interface RefDiagnosis {
  readonly typing: boolean;
  readonly message: string;
  readonly suggestedCanonical: string | null;
  readonly example?: string;
}

/**
 * Explains why a Bible reference didn't parse and proposes a gentle, accurate repair
 * (clamping out-of-bounds chapters/verses, swapping reversed ranges, or fixing book typos).
 */
function diagnoseInvalidRef(rawRef: string, prefix = "@"): RefDiagnosis {
  const s = rawRef.trim();
  if (!s || /^[1-3]?\s*[A-Za-z]*[.:-]$/.test(s) || /^([1-3]?[A-Za-z]+)[.\s]+\d+[.:-]$/.test(s)) {
    return {
      typing: true,
      message: "Finish the passage reference with a chapter or verse number.",
      suggestedCanonical: null,
      example: `${prefix}ROM.8.1 or ${prefix}ROM.8.1-4`,
    };
  }

  // Try extracting book + numbers loosely
  const m =
    /^([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)(?:[.\s]+(\d+)(?:[:.\s]+(\d+)(?:\s*[-–—]\s*(?:(\d+)[:.](\d+)|(\d+)))?|\s*[-–—]\s*(\d+))?)?$/.exec(
      s,
    );
  if (!m) {
    return {
      typing: false,
      message: `Couldn't recognize '${s}' as a Bible reference. Try a book, chapter, and verse like ${prefix}ROM.8.1.`,
      suggestedCanonical: null,
      example: `${prefix}ROM.8.1-4`,
    };
  }

  const rawBook = m[1].trim();
  const exactCode = resolveBookCode(rawBook);
  const bookMatch = exactCode
    ? { code: exactCode, name: BOOK_BY_CODE.get(exactCode)!.name }
    : fuzzyResolveBook(rawBook);

  if (!bookMatch) {
    return {
      typing: false,
      message: `Couldn't find a Bible book named '${rawBook}'. Try a standard name or 3-letter code like ${prefix}ROM.8.1 or ${prefix}PSA.51.1.`,
      suggestedCanonical: null,
      example: `${prefix}ROM.8.1`,
    };
  }

  const book = BOOK_BY_CODE.get(bookMatch.code)!;
  const ch = m[2] !== undefined ? Number(m[2]) : null;
  const vStart = m[3] !== undefined ? Number(m[3]) : null;
  const endChCross = m[4] !== undefined ? Number(m[4]) : null;
  const vEndCross = m[5] !== undefined ? Number(m[5]) : null;
  const vEndSame = m[6] !== undefined ? Number(m[6]) : null;
  const chEndRange = m[7] !== undefined ? Number(m[7]) : null;

  // Typo in book name alone: re-check with corrected book code
  if (!exactCode) {
    const suffix = s.slice(m[1].length);
    const fixed = parseRef(`${book.code}${suffix}`);
    if (fixed) {
      return {
        typing: false,
        message: `Did you mean ${book.name}? Use ${prefix}${fixed.canonical}.`,
        suggestedCanonical: fixed.canonical,
      };
    }
  }

  // Chapter out of bounds
  if (ch !== null && (ch < 1 || ch > book.chapters)) {
    const clampedCh = Math.min(Math.max(1, ch), book.chapters);
    const maxV = engMaxVerse(book.code, clampedCh) ?? 1;
    const clampedV = vStart !== null ? Math.min(Math.max(1, vStart), maxV) : null;
    const suggested = clampedV !== null ? `${book.code}.${clampedCh}.${clampedV}` : `${book.code}.${clampedCh}`;
    return {
      typing: false,
      message: `${book.name} has ${book.chapters} ${book.chapters === 1 ? "chapter" : "chapters"} — adjust to ${prefix}${suggested}.`,
      suggestedCanonical: suggested,
    };
  }

  // Chapter range reversed or end chapter out of bounds
  if (ch !== null && chEndRange !== null) {
    const c1 = Math.min(Math.max(1, ch), book.chapters);
    const c2 = Math.min(Math.max(1, chEndRange), book.chapters);
    const lo = Math.min(c1, c2);
    const hi = Math.max(c1, c2);
    const suggested = lo === hi ? `${book.code}.${lo}` : `${book.code}.${lo}-${hi}`;
    const msg =
      chEndRange < ch
        ? `Chapter ranges run low to high — swap to ${prefix}${suggested}.`
        : `${book.name} ends at chapter ${book.chapters} — adjust to ${prefix}${suggested}.`;
    return { typing: false, message: msg, suggestedCanonical: suggested };
  }

  // Reversed same-chapter verse range
  if (ch !== null && vStart !== null && vEndSame !== null && vEndSame < vStart) {
    const maxV = engMaxVerse(book.code, ch) ?? 1;
    const lo = Math.min(Math.max(1, vEndSame), maxV);
    const hi = Math.min(Math.max(1, vStart), maxV);
    const suggested = lo === hi ? `${book.code}.${ch}.${lo}` : `${book.code}.${ch}.${lo}-${hi}`;
    return {
      typing: false,
      message: `Verse ranges run low to high — swap to ${prefix}${suggested}.`,
      suggestedCanonical: suggested,
    };
  }

  // Verse out of bounds
  if (ch !== null && vStart !== null) {
    const maxStart = engMaxVerse(book.code, ch);
    if (maxStart !== null && (vStart < 1 || vStart > maxStart)) {
      const clamped = Math.min(Math.max(1, vStart), maxStart);
      const suggested = `${book.code}.${ch}.${clamped}`;
      return {
        typing: false,
        message: `${book.name} ${ch} has ${maxStart} ${maxStart === 1 ? "verse" : "verses"} in English numbering — adjust to ${prefix}${suggested}.`,
        suggestedCanonical: suggested,
      };
    }
    if (vEndSame !== null && maxStart !== null && vEndSame > maxStart) {
      const suggested = vStart === maxStart ? `${book.code}.${ch}.${vStart}` : `${book.code}.${ch}.${vStart}-${maxStart}`;
      return {
        typing: false,
        message: `${book.name} ${ch} ends at verse ${maxStart} — adjust to ${prefix}${suggested}.`,
        suggestedCanonical: suggested,
      };
    }
    if (endChCross !== null && vEndCross !== null) {
      const clampedEndCh = Math.min(Math.max(ch, endChCross), book.chapters);
      const maxEnd = engMaxVerse(book.code, clampedEndCh) ?? 1;
      const clampedEndV = Math.min(Math.max(1, vEndCross), maxEnd);
      const suggested = `${book.code}.${ch}.${vStart}-${clampedEndCh}.${clampedEndV}`;
      return {
        typing: false,
        message:
          endChCross < ch
            ? `Cross-chapter ranges run forward — adjust to ${prefix}${suggested}.`
            : `${book.name} ${clampedEndCh} ends at verse ${maxEnd} — adjust to ${prefix}${suggested}.`,
        suggestedCanonical: suggested,
      };
    }
  }

  return {
    typing: false,
    message: `Couldn't validate '${s}' — try ${prefix}${book.code}.1.1.`,
    suggestedCanonical: `${book.code}.1.1`,
  };
}

// ---------------------------------------------------------------------------
// 1. Forgiving Selection Dock Normalizer & Whisper Hint
// ---------------------------------------------------------------------------

export interface NormalizedInlineCommand {
  readonly kind: "mark" | "xref" | "note" | "read" | "chain";
  /** Clean canonical .leaf statement body (without leading 2-space indent or auto `[by ...]` suffix) */
  readonly statement: string;
  /** True when we gently repaired/normalized casual user syntax (so we can show a subtle learning whisper) */
  readonly normalized: boolean;
  /** For `read`, the parsed ISO dates + optional plan so `applyGuiReadToSource` can merge compactly */
  readonly readDates?: readonly string[];
  readonly readPlan?: string | null;
  readonly readTags?: readonly string[];
  readonly readHasBy?: boolean;
  /** For `chain`, the target chain name */
  readonly chainName?: string;
}

function splitTrailingTagsAndBracket(raw: string): {
  readonly core: string;
  readonly tags: readonly string[];
  readonly bracket: string;
} {
  let text = raw.trim();
  let bracket = "";

  // Extract trailing `[...]` (or auto-close unclosed `[by ...` / `[rel ...` / `[plan ...` / `[tr ...` / `[date ...`)
  const closedM = /\s*(\[(?:[^\]])*\])$/.exec(text);
  if (closedM) {
    bracket = closedM[1];
    text = text.slice(0, closedM.index).trimEnd();
  } else {
    const openM = /\s*(\[(?:by|rel|verified|plan|date|tr)\b[^\]]*)$/i.exec(text);
    if (openM) {
      bracket = `${openM[1].trimEnd()}]`;
      text = text.slice(0, openM.index).trimEnd();
    }
  }

  const tags: string[] = [];
  const core = text
    .replace(/(?:^|[ \t]+)(#\p{L}[\p{L}\p{N}\p{M}_-]*)(?=\s|$)/gu, (_, tag: string) => {
      tags.push(tag);
      return "";
    })
    .replace(/^\n+|\n+$/g, "");

  return { core, tags, bracket };
}

function formatNoteStatement(text: string, tags: readonly string[], bracket: string): string {
  const tagStr = tags.length > 0 ? ` ${tags.join(" ")}` : "";
  const brStr = bracket ? ` ${bracket}` : "";
  const bodyLines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => (l.trim() ? `    ${l.trimEnd()}` : ""))
    .join("\n");
  return `note:${tagStr}${brStr}\n${bodyLines}`;
}

function parseRefsList(raw: string): { canonicals: string[]; changed: boolean } | null {
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const canonicals: string[] = [];
  let changed = false;
  for (const p of parts) {
    const parsed = parseRef(p);
    if (!parsed) return null;
    if (parsed.canonical !== p) changed = true;
    canonicals.push(parsed.canonical);
  }
  return { canonicals, changed };
}

/**
 * Classifies and gently normalizes Selection Dock input so Bible note-takers
 * never accidentally emit invalid syntax — and ordinary prose starting with
 * words like "Mark of...", "Read this...", or "Note how..." always stays a note.
 */
export function normalizeInlineInput(
  rawInput: string,
  todayIso = defaultTodayIso(),
): NormalizedInlineCommand | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.startsWith("/")) return null;

  // 1. Chain: `chain "Seed of the Woman"` or `chain Seed of the Woman`
  const chainM = /^chain\s+(.+)$/i.exec(trimmed);
  if (chainM) {
    const name = chainM[1].trim().replace(/^"|"$/g, "");
    if (name) {
      const normalized = !/^chain\s+"[^"]+"$/.test(trimmed);
      return {
        kind: "chain",
        statement: `chain "${name}"`,
        normalized,
        chainName: name,
      };
    }
  }

  // 2. Arrow-led xref: `-> Rom 5:1`, `<-> GAL.4.6`, `→ ROM.5.1`, `↔ GAL.4.6`
  const arrowM = /^(->|<->|=>|<=>|-->|→|↔)\s+(.+)$/.exec(trimmed);
  if (arrowM) {
    const arrow = arrowM[1] === "<->" || arrowM[1] === "<=>" || arrowM[1] === "↔" ? "<->" : "->";
    const { core, bracket } = splitTrailingTagsAndBracket(arrowM[2]);
    const refs = parseRefsList(core);
    if (refs) {
      const brStr = bracket ? ` ${bracket}` : "";
      const stmt = `xref ${arrow} ${refs.canonicals.join(", ")}${brStr}`;
      return {
        kind: "xref",
        statement: stmt,
        normalized: true,
      };
    }
  }

  // 3. Explicit `xref ...` (handles missing arrow `xref Rom 5:1` or alternate arrows `xref => ROM.5.1`)
  const xrefM = /^xref\s+(.+)$/i.exec(trimmed);
  if (xrefM) {
    const { core, bracket } = splitTrailingTagsAndBracket(xrefM[1]);
    const innerArrow = /^(->|<->|=>|<=>|-->|→|↔)?\s*(.+)$/.exec(core);
    if (innerArrow) {
      const rawArr = innerArrow[1] ?? "";
      const arrow = rawArr === "<->" || rawArr === "<=>" || rawArr === "↔" ? "<->" : "->";
      const refs = parseRefsList(innerArrow[2]);
      if (refs) {
        const brStr = bracket ? ` ${bracket}` : "";
        const stmt = `xref ${arrow} ${refs.canonicals.join(", ")}${brStr}`;
        const normalized = stmt !== trimmed;
        return { kind: "xref", statement: stmt, normalized };
      }
    }
  }

  // 4. `mark ...` (style/color alias, styleless `#tag`, OR quoted phrase — never hijacks "Mark of the Spirit...")
  const markM = /^mark\s+(.+)$/i.exec(trimmed);
  if (markM) {
    const { core, tags, bracket } = splitTrailingTagsAndBracket(markM[1]);
    const tagStr = tags.length > 0 ? ` ${tags.join(" ")}` : "";
    const brStr = bracket ? ` ${bracket}` : "";

    // `mark #tag` or `mark none #tag` (styleless passage tag/bookmark)
    if ((!core || /^none$/i.test(core)) && tags.length > 0) {
      const stmt = `mark${tagStr}${brStr}`;
      return {
        kind: "mark",
        statement: stmt,
        normalized: stmt !== trimmed,
      };
    }

    // `mark "phrase"` (omitted style -> default gold)
    if (core.startsWith('"')) {
      const phrase = core.slice(1).replace(/"$/, "").trim();
      if (phrase) {
        return {
          kind: "mark",
          statement: `mark gold "${phrase}"${tagStr}${brStr}`,
          normalized: true,
        };
      }
    }

    const tokM = /^(\S+)(?:\s+([\s\S]+))?$/.exec(core);
    if (tokM) {
      const style = resolveStyleAlias(tokM[1]);
      if (style) {
        const rest = (tokM[2] ?? "").trim();
        let phrasePart = "";
        if (rest) {
          if (rest.startsWith('"')) {
            const inner = rest.slice(1).replace(/"$/, "").trim();
            if (inner) phrasePart = ` "${inner}"`;
          } else {
            phrasePart = ` "${rest.replace(/"/g, '\\"')}"`;
          }
        }
        const stmt = `mark ${style}${phrasePart}${tagStr}${brStr}`;
        const normalized = stmt !== trimmed;
        return { kind: "mark", statement: stmt, normalized };
      }
    }
    // Otherwise fall through to plain note! ("Mark of a true believer...")
  }

  // 5. `read ...` (only when followed by recognizable dates / today / yesterday, or `#tags` shorthand for today — never hijacks "Read this aloud...")
  const readM = /^read\s+(.+)$/i.exec(trimmed);
  if (readM) {
    const { core, tags, bracket } = splitTrailingTagsAndBracket(readM[1]);
    const rawParts = core
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    const resolved: string[] = [];
    let allValid = rawParts.length > 0;
    if (rawParts.length === 0 && tags.length > 0) {
      resolved.push(todayIso);
      allValid = true;
    } else {
      for (const part of rawParts) {
        const iso = resolveNaturalDate(part, todayIso);
        if (!iso) {
          allValid = false;
          break;
        }
        resolved.push(iso);
      }
    }
    if (allValid) {
      const tagStr = tags.length > 0 ? ` ${tags.join(" ")}` : "";
      const brStr = bracket ? ` ${bracket}` : "";
      const stmt = `read ${resolved.join(", ")}${tagStr}${brStr}`;
      const planM = /\bplan\s+"([^"]+)"/.exec(bracket);
      const hasBy = /\bby\s+\S+/.test(bracket);
      return {
        kind: "read",
        statement: stmt,
        normalized: stmt !== trimmed,
        readDates: resolved,
        readTags: tags,
        readPlan: planM ? planM[1] : null,
        readHasBy: hasBy,
      };
    }
    // Otherwise fall through to plain note! ("Read this with Pastor Mark...")
  }

  // 6. Explicit `note ...` (quoted, unclosed quote, or unquoted prose)
  const noteM = /^note(?::|\s+([\s\S]*))$/i.exec(trimmed);
  if (noteM && trimmed.toLowerCase().startsWith("note ")) {
    const { core, tags, bracket } = splitTrailingTagsAndBracket(noteM[1] ?? "");
    if (core.startsWith('"')) {
      const inner = core.slice(1).replace(/"$/, "").trim();
      const stmt = formatNoteStatement(inner || core, tags, bracket);
      return { kind: "note", statement: stmt, normalized: stmt !== trimmed };
    }
    if (core) {
      // Unquoted `note ...`: save cleanly as a quoted note (preserve user's wording if it reads like a sentence)
      const looksLikeSentence = /^(?:how|that|the|this|these|why|when|what|here|also)\b/i.test(core);
      const noteText = looksLikeSentence ? trimmed.replace(/(?:^|\s)(#[A-Za-z][A-Za-z0-9_-]*)(?=\s|$)/g, "").replace(/\s*\[[^\]]*\]?$/, "").trim() : core;
      const stmt = formatNoteStatement(noteText, tags, bracket);
      return { kind: "note", statement: stmt, normalized: !looksLikeSentence };
    }
  }

  // 7. Bare `#tag` list (no prose) -> styleless passage mark (`mark #tag...`)
  const { core, tags, bracket } = splitTrailingTagsAndBracket(trimmed);
  if (!core && tags.length > 0) {
    const brStr = bracket ? ` ${bracket}` : "";
    return {
      kind: "mark",
      statement: `mark ${tags.join(" ")}${brStr}`,
      normalized: true,
    };
  }

  // 8. Plain margin note prose (default — zero friction!)
  const stmt = formatNoteStatement(core || trimmed, tags, bracket);
  return { kind: "note", statement: stmt, normalized: false };
}

export interface InlineHint {
  readonly text: string;
  readonly preview?: string;
}

/**
 * Provides a whisper-quiet learning hint inside the floating Selection Dock ONLY when
 * the user is typing a structured command or casual shorthand — never interrupts plain notes.
 */
export function guideInlineInput(rawInput: string, todayIso = defaultTodayIso()): InlineHint | null {
  const t = rawInput.trim();
  if (!t || t.startsWith("/")) return null;

  if (/^mark$/i.test(t)) {
    return {
      text: "Add a style (gold, blue, green, pink, purple, orange, underline) or a #tag.",
      preview: 'mark #bookmark  or  mark gold "phrase"',
    };
  }
  if (/^(xref|->|<->)$/i.test(t)) {
    return { text: "Add a reference to link.", preview: "xref -> ROM.5.1" };
  }
  if (/^read$/i.test(t)) {
    return { text: `Add a date, "today", or #tags (${todayIso}).`, preview: `read ${todayIso}` };
  }
  if (/^note$/i.test(t)) {
    return { text: "You can type your note directly — quotes and note keyword are added automatically." };
  }

  // Incomplete xref target (e.g. `xref -> ` or `-> Rom 99:1`)
  const xrefPartial = /^(?:xref\s+)?(->|<->)\s+(.+)$/i.exec(t);
  if (xrefPartial) {
    const { core } = splitTrailingTagsAndBracket(xrefPartial[2]);
    const lastSeg = core.split(",").pop()?.trim() ?? "";
    if (lastSeg && !parseRef(lastSeg)) {
      const diag = diagnoseInvalidRef(lastSeg, "");
      if (!diag.typing) {
        return {
          text: diag.message,
          preview: diag.suggestedCanonical ? `xref ${xrefPartial[1]} ${diag.suggestedCanonical}` : undefined,
        };
      }
      return null;
    }
  }

  const norm = normalizeInlineInput(t, todayIso);
  if (norm && norm.normalized) {
    return {
      text: "Saves as",
      preview: norm.statement.split("\n")[0],
    };
  }
  return null;
}

export function applyInlineInputToSource(
  source: string,
  ref: string,
  rawInput: string,
  actor = "human:reader",
): string {
  return applyInlineInputInSource(source, ref, rawInput, actor, todayIsoDate());
}

// ---------------------------------------------------------------------------
// 2. Calm, Actionable Script Guidance (replaces harsh red compiler errors)
// ---------------------------------------------------------------------------

export interface GuideFix {
  readonly id: string;
  readonly label: string;
  readonly preview?: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly replacement: readonly string[];
  readonly kind?: "replace-lines" | "prepend" | "format" | "convert";
}

export interface GuidedDiagnostic {
  readonly line: number;
  readonly code: string;
  readonly tone: "typing" | "suggestion" | "style";
  readonly message: string;
  readonly example?: string;
  readonly fixes: readonly GuideFix[];
}

export interface GuideDocumentOptions {
  /** 1-based line number in the full source where the user's cursor currently is */
  readonly activeLine?: number;
  /** Currently viewed chapter in the reader (e.g. "ROM.8") for smart anchor suggestions */
  readonly currentChapter?: string;
  readonly todayIso?: string;
  /** Active human actor (e.g. "human:reader") for author/verification quick-fixes */
  readonly activeActor?: string;
}

function getIndent(line: string): string {
  return /^(\s*)/.exec(line)?.[1] ?? "";
}

function indentStatement(stmt: string, indent: string): string[] {
  return stmt.split("\n").map((l, idx) => (idx === 0 ? `${indent}${l}` : `${indent}  ${l.trim()}`));
}

function findPrecedingRef(lines: readonly string[], lineNum: number): string | null {
  for (let i = Math.min(lineNum - 2, lines.length - 1); i >= 0; i--) {
    const t = lines[i].trim();
    if (!t) continue;
    if (t.startsWith("@")) {
      const p = parseRef(t.slice(1).split(/\s+#/)[0]);
      return p?.canonical ?? t.slice(1).trim();
    }
    if (/^(chain|rule)\s+/i.test(t)) return null;
  }
  return null;
}

function isMidTypingLine(rawLine: string): boolean {
  const t = rawLine.trim();
  if (!t) return false;
  if (/^@(?:[1-3]?[A-Za-z]*(?:[.\s]+\d+)?[.:-]?)?$/.test(t)) return true;
  if (/^(?:mark|xref|note:?|read|where|tag|by|v11n|date|title|chain|rule)$/i.test(t)) return true;
  if (/^(?:xref\s+)?(?:->|<->|-|<-)$/.test(t)) return true;
  if (/^xref\s+(?:->|<->)\s+.*[.:,-]$/i.test(t)) return true;
  const markPref = /^mark\s+([a-z]+)$/i.exec(t);
  if (markPref && STYLES.some((s) => s.startsWith(markPref[1].toLowerCase()) && s !== markPref[1].toLowerCase())) {
    return true;
  }
  if (/^mark\s+(?:gold|blue|green|pink|purple|orange|underline)\s+"[^"]*$/i.test(t)) return true;
  if (/^note\s+"[^"]*$/i.test(t)) return true;
  if (/^read\s+\d{1,4}(?:-\d{0,2}(?:-\d{0,2})?)?$/i.test(t)) return true;
  if (/^by\s+(?:h|hu|hum|huma|human:?|s|so|sou|sour|sourc|source:?|a|ai:?|g|gr|gro|grou|group:?)$/i.test(t)) return true;
  if (/^v11n\s+(?:e|en|o|or|l|lx|c|ca|cat)$/i.test(t)) return true;
  if (/^where\s+.*(?:\band|\bor|\bnot|=|!=|~|\bin)$/i.test(t)) return true;
  return false;
}

export type NormalizedRefQuery = WasmNormalizedQuery;

/**
 * Delegates casual Interleaf query clause normalization to the single-source Rust engine
 * (`wasm_guide_query`). Returns `null` when nothing needed normalization.
 */
export function normalizeQueryClauses(
  rawQuery: string,
  provider: StudyProvider = emptyStudyProvider,
  activeActor = "human:reader",
): NormalizedRefQuery | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;
  return callGuideQueryWasm(trimmed, { activeActor, provider }).normalized;
}

function guideWhereClauseError(
  whereExpr: string,
  error: string,
  lineNum: number,
  indent: string,
): { message: string; example?: string; fixes: GuideFix[] } {
  const guided = callGuideQueryWasm(`verses where ${whereExpr}`, { error });
  const fixes: GuideFix[] = [];
  const firstChip = guided.chips[0];
  if (firstChip && /^verses\s+where\s+/i.test(firstChip.query)) {
    const fixedExpr = firstChip.query.replace(/^verses\s+where\s+/i, "").trim();
    if (fixedExpr && fixedExpr !== whereExpr.trim()) {
      const nextLine = `${indent}where ${fixedExpr}`;
      const corr = guided.normalized?.corrections[0];
      const label =
        corr && /Unknown query field/i.test(error)
          ? `Use ${corr.field}`
          : corr
            ? `Use ${corr.correctedClause}`
            : `Use ${fixedExpr}`;
      fixes.push({
        id: `where-fix:${lineNum}`,
        label,
        preview: nextLine.trim(),
        startLine: lineNum,
        endLine: lineNum,
        replacement: [nextLine],
      });
      return { message: guided.message, fixes };
    }
  }
  return {
    message: `Adjust this filter so Interleaf can evaluate it — for example, 'where ref in ROM.8 and strongs = G4151'.`,
    example: "where ref in ROM.8 and strongs = G4151",
    fixes,
  };
}

/**
 * Transforms strict parser diagnostics into calm, warm, human-first writing guidance
 * with concrete syntax previews and 1-click fixes. Never alters parser conformance.
 */
export function guideDocumentDiagnostics(
  source: string,
  diagnostics: readonly Diagnostic[],
  options: GuideDocumentOptions = {},
): readonly GuidedDiagnostic[] {
  const lines = source.split(/\r?\n/);
  const todayIso = options.todayIso ?? defaultTodayIso();
  const meActor = options.activeActor ?? "human:reader";
  const meWire = formatActor(meActor);
  const meSlug = sanitizeAuthorSlug(meActor) || "reader";
  const defaultAnchor = options.currentChapter ? `${options.currentChapter}.1` : "ROM.8.1";
  const out: GuidedDiagnostic[] = [];
  const consumedLines = new Set<number>();
  const seenE018Lines = new Set<number>();
  // Suppress cascading `E010` notices on indented lines beneath an already-guided broken top-level header (`E004`/`E009`)
  const brokenHeaderLines = new Set(
    diagnostics
      .filter((d) => (d.code === "E004" || d.code === "E009") && !/^\s/.test(lines[d.line - 1] ?? ""))
      .map((d) => d.line),
  );
  const hasBrokenParentHeader = (lineNum: number): boolean => {
    for (let k = lineNum - 2; k >= 0; k--) {
      const l = lines[k] ?? "";
      if (!l.trim()) continue;
      if (!/^\s/.test(l)) return brokenHeaderLines.has(k + 1);
    }
    return false;
  };

  for (const d of diagnostics) {
    if (consumedLines.has(d.line)) continue;
    const rawLine = lines[d.line - 1] ?? "";
    const trimmed = rawLine.trim();
    const indent = getIndent(rawLine) || "  ";
    const isActivelyTyping = options.activeLine === d.line && isMidTypingLine(rawLine);

    if (isActivelyTyping) {
      const typingHint = buildTypingHint(trimmed, todayIso, meActor);
      if (typingHint) {
        out.push({
          line: d.line,
          code: d.code,
          tone: "typing",
          message: typingHint.message,
          example: typingHint.example,
          fixes: typingHint.fixes.map((f) => ({ ...f, startLine: d.line, endLine: d.line })),
        });
        continue;
      }
    }

    switch (d.code) {
      case "E001": {
        out.push({
          line: 1,
          code: d.code,
          tone: "suggestion",
          message: "Add a file author at the top so your notes stay clearly separated from AI suggestions.",
          example: `by ${meWire}`,
          fixes: [
            {
              id: "fix:E001",
              label: `Add by ${meWire}`,
              preview: `by ${meWire}`,
              startLine: 0,
              endLine: 0,
              replacement: [`by ${meWire}`],
              kind: "prepend",
            },
          ],
        });
        break;
      }

      case "E002": {
        const actorM = /\bby\s+([^,\]]+)/.exec(rawLine);
        const badActor = (actorM?.[1] ?? "").trim();
        const cleaned = sanitizeAuthorSlug(badActor) || meSlug;
        const suggested = formatActor(`human:${cleaned}`);
        const nextLine = actorM ? rawLine.replace(`by ${actorM[1]}`, `by ${suggested}`) : rawLine;
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: `Prefix '${badActor || "the author"}' with human:, source:, ai:, or group: so provenance stays clear.`,
          example: `by ${suggested}`,
          fixes: actorM
            ? [
                {
                  id: `fix:E002:${d.line}`,
                  label: `Use ${suggested}`,
                  preview: nextLine.trim(),
                  startLine: d.line,
                  endLine: d.line,
                  replacement: [nextLine],
                },
              ]
            : [],
        });
        break;
      }

      case "E003": {
        const fixes: GuideFix[] = [];
        if (/^status\s+\S+$/.test(trimmed)) {
          fixes.push({
            id: `fix:E003:strip:${d.line}`,
            label: "Remove status verified",
            startLine: d.line,
            endLine: d.line,
            replacement: [],
          });
        } else {
          const bm = /\s*\[([^\]]+)\]\s*$/.exec(rawLine);
          if (bm) {
            const kept = bm[1]
              .split(",")
              .map((p) => p.trim())
              .filter((p) => p && !/^status\s+/.test(p));
            const stripped =
              kept.length > 0 ? `${rawLine.slice(0, bm.index)} [${kept.join(", ")}]` : rawLine.slice(0, bm.index);
            fixes.push({
              id: `fix:E003:strip:${d.line}`,
              label: "Keep as proposed",
              preview: stripped.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [stripped],
            });
            const verified = `${rawLine.slice(0, bm.index)} [${[...kept, `verified ${meActor} ${todayIso}`].join(", ")}]`;
            fixes.push({
              id: `fix:E003:verify:${d.line}`,
              label: `Verify as ${meActor}`,
              preview: verified.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [verified],
            });
          }
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: `AI suggestions stay proposed until a human verifies them — remove 'status verified' or stamp 'verified ${meActor}'.`,
          fixes,
        });
        break;
      }

      case "E004": {
        // Anchor line `@...`
        if (trimmed.startsWith("@")) {
          const rawRef = trimmed.slice(1).split(/\s+#/)[0].trim();
          const diag = diagnoseInvalidRef(rawRef);
          const fixes: GuideFix[] = [];
          if (diag.suggestedCanonical) {
            const nextLine = rawLine.replace(`@${rawRef}`, `@${diag.suggestedCanonical}`);
            fixes.push({
              id: `fix:E004:${d.line}`,
              label: `Use @${diag.suggestedCanonical}`,
              preview: `@${diag.suggestedCanonical}`,
              startLine: d.line,
              endLine: d.line,
              replacement: [nextLine],
            });
          }
          out.push({
            line: d.line,
            code: d.code,
            tone: diag.typing ? "typing" : "suggestion",
            message: diag.message,
            example: diag.example,
            fixes,
          });
        } else {
          // Bad target inside `xref` or `chain`
          const targetM = /'([^']+)'/.exec(d.message);
          const badRef = targetM?.[1] ?? "";
          const diag = diagnoseInvalidRef(badRef, "");
          const fixes: GuideFix[] = [];
          if (badRef && diag.suggestedCanonical && rawLine.includes(badRef)) {
            const nextLine = rawLine.replace(badRef, diag.suggestedCanonical);
            fixes.push({
              id: `fix:E004:${d.line}:${badRef}`,
              label: `Use ${diag.suggestedCanonical}`,
              preview: nextLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [nextLine],
            });
          }
          out.push({
            line: d.line,
            code: d.code,
            tone: diag.typing ? "typing" : "suggestion",
            message: diag.message,
            example: diag.example,
            fixes,
          });
        }
        break;
      }

      case "E005": {
        const verM = /\bverified\s+([^\s,\]]+)/.exec(rawLine);
        const badVer = verM?.[1] ?? "";
        const cleaned = badVer.includes(":") ? meSlug : sanitizeAuthorSlug(badVer) || meSlug;
        const verWire = formatActor(`human:${cleaned}`);
        const nextLine = verM ? rawLine.replace(`verified ${badVer}`, `verified ${verWire}`) : rawLine;
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: `Only a human reader can verify an artifact — use 'verified ${verWire}'.`,
          fixes: verM
            ? [
                {
                  id: `fix:E005:${d.line}`,
                  label: `Use verified ${verWire}`,
                  preview: nextLine.trim(),
                  startLine: d.line,
                  endLine: d.line,
                  replacement: [nextLine],
                },
              ]
            : [],
        });
        break;
      }

      case "E006": {
        // Inspect lines belonging to this rule block to see what is missing
        let hasWhere = false;
        let hasAction = false;
        let endIdx = d.line - 1;
        for (let k = d.line; k < lines.length; k++) {
          if (lines[k].trim() && !/^\s/.test(lines[k])) break;
          if (/^\s+where\s+/.test(lines[k])) hasWhere = true;
          if (/^\s+(?:mark|tag)\s+/.test(lines[k])) hasAction = true;
          if (lines[k].trim()) endIdx = k;
        }
        const blockLines = lines.slice(d.line - 1, endIdx + 1);
        const fixes: GuideFix[] = [];
        if (hasWhere && !hasAction) {
          fixes.push({
            id: `fix:E006:mark:${d.line}`,
            label: "Add mark gold",
            preview: "  mark gold",
            startLine: d.line,
            endLine: endIdx + 1,
            replacement: [...blockLines, "  mark gold"],
          });
          fixes.push({
            id: `fix:E006:tag:${d.line}`,
            label: "Add tag #study",
            preview: "  tag #study",
            startLine: d.line,
            endLine: endIdx + 1,
            replacement: [...blockLines, "  tag #study"],
          });
        } else if (!hasWhere) {
          const scope = options.currentChapter ?? "ROM.8";
          const addition = hasAction ? [`  where ref in ${scope}`] : [`  where ref in ${scope}`, "  mark gold"];
          fixes.push({
            id: `fix:E006:where:${d.line}`,
            label: `Add where ref in ${scope}`,
            preview: `where ref in ${scope}`,
            startLine: d.line,
            endLine: endIdx + 1,
            replacement: [...blockLines, ...addition],
          });
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: !hasWhere
            ? "Add a 'where' line so this rule knows which verses or notes to match."
            : "Add a 'mark <color>' or 'tag #name' line to finish this rule.",
          example: "  where ref in ROM.8 and strongs = G4151",
          fixes,
        });
        break;
      }

      case "E007": {
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: "Interleaf uses canonical 'v11n eng' (all 85 Protestant + Deuterocanonical books); translate versification at the corpus display edge.",
          fixes: [
            {
              id: `fix:E007:${d.line}`,
              label: "Use v11n eng",
              preview: "v11n eng",
              startLine: d.line,
              endLine: d.line,
              replacement: ["v11n eng"],
            },
          ],
        });
        break;
      }

      case "E009": {
        // Unexpected top-level line: maybe forgot `@`, forgot 2-space indent, or typed plain prose
        const parsedRef = parseRef(trimmed);
        if (parsedRef) {
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: `Passage anchors start with '@' — turn '${trimmed}' into @${parsedRef.canonical}.`,
            fixes: [
              {
                id: `fix:E009:at:${d.line}`,
                label: `Add @ → @${parsedRef.canonical}`,
                preview: `@${parsedRef.canonical}`,
                startLine: d.line,
                endLine: d.line,
                replacement: [`@${parsedRef.canonical}`],
              },
            ],
          });
          break;
        }

        const prevRef = findPrecedingRef(lines, d.line);
        const norm = normalizeInlineInput(trimmed, todayIso);
        const isStatementKw = /^(mark|xref|note:?|read|->|<->)\b/i.test(trimmed);

        if (isStatementKw && prevRef && norm) {
          const indented = indentStatement(norm.statement, "  ");
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: `Indent this line by 2 spaces to attach it under @${prevRef}.`,
            fixes: [
              {
                id: `fix:E009:indent:${d.line}`,
                label: `Indent under @${prevRef}`,
                preview: indented[0],
                startLine: d.line,
                endLine: d.line,
                replacement: indented,
              },
            ],
          });
          break;
        }

        const fixes: GuideFix[] = [];
        if (prevRef && norm) {
          const asNote = indentStatement(norm.statement, "  ");
          fixes.push({
            id: `fix:E009:attach:${d.line}`,
            label: `Add as note on @${prevRef}`,
            preview: asNote[0],
            startLine: d.line,
            endLine: d.line,
            replacement: asNote,
          });
        } else if (norm) {
          const asBlock = [`@${defaultAnchor}`, ...indentStatement(norm.statement, "  ")];
          fixes.push({
            id: `fix:E009:anchor:${d.line}`,
            label: `Note under @${defaultAnchor}`,
            preview: `@${defaultAnchor} · ${norm.statement.split("\n")[0]}`,
            startLine: d.line,
            endLine: d.line,
            replacement: asBlock,
          });
        }
        fixes.push({
          id: `fix:E009:comment:${d.line}`,
          label: "Make # comment",
          preview: `# ${trimmed}`,
          startLine: d.line,
          endLine: d.line,
          replacement: [`# ${trimmed}`],
        });
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: prevRef
            ? `Lines outside a block need an @REF anchor or 2-space indent under @${prevRef}.`
            : `Start a passage block with @${defaultAnchor}, or begin with '#' for a comment.`,
          fixes,
        });
        break;
      }

      case "E010": {
        if (hasBrokenParentHeader(d.line)) break;
        const norm = normalizeInlineInput(trimmed, todayIso);
        const bodyLines = norm ? indentStatement(norm.statement, "  ") : [rawLine];
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: `Add a passage anchor like @${defaultAnchor} above this line so Interleaf knows which verse it belongs to.`,
          fixes: [
            {
              id: `fix:E010:${d.line}`,
              label: `Anchor to @${defaultAnchor}`,
              preview: `@${defaultAnchor}`,
              startLine: d.line,
              endLine: d.line,
              replacement: [`@${defaultAnchor}`, ...bodyLines],
            },
          ],
        });
        break;
      }

      case "E011": {
        // Invalid mark style or missing style before quote
        const { core, tags, bracket } = splitTrailingTagsAndBracket(trimmed.replace(/^mark\s+/i, ""));
        const tagStr = tags.length > 0 ? ` ${tags.join(" ")}` : "";
        const brStr = bracket ? ` ${bracket}` : "";
        const fixes: GuideFix[] = [];

        if (core.startsWith('"')) {
          const phrase = core.slice(1).replace(/"$/, "").trim();
          const goldLine = `${indent}mark gold "${phrase}"${tagStr}${brStr}`;
          const blueLine = `${indent}mark blue "${phrase}"${tagStr}${brStr}`;
          fixes.push(
            {
              id: `fix:E011:gold:${d.line}`,
              label: "Use gold",
              preview: goldLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [goldLine],
            },
            {
              id: `fix:E011:blue:${d.line}`,
              label: "Use blue",
              preview: blueLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [blueLine],
            },
          );
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: "Choose a highlight color before the phrase — gold, blue, green, pink, purple, orange, or underline.",
            fixes,
          });
          break;
        }

        const tokM = /^(\S+)([\s\S]*)$/.exec(core);
        const badStyle = tokM?.[1] ?? "";
        const rest = tokM?.[2] ?? "";
        const restTrim = rest.trim();

        // Bare date in mark style slot (e.g. `mark 2026-10-24 #favorite`): preserve the date!
        const parsedDate = badStyle ? resolveNaturalDate(badStyle, todayIso) : null;
        if (parsedDate && !restTrim.startsWith('"')) {
          const innerMeta = bracket ? bracket.slice(1, -1).trim() : "";
          const hasDateMeta = /(?:^|,)\s*date\s+/i.test(innerMeta);
          const dateBracket = hasDateMeta
            ? brStr
            : innerMeta
              ? ` [${innerMeta}, date ${parsedDate}]`
              : ` [date ${parsedDate}]`;
          if (tags.length > 0 && !restTrim) {
            const stylelessLine = `${indent}mark${tagStr}${dateBracket}`;
            fixes.push({
              id: `fix:E011:date-styleless:${d.line}`,
              label: `Use [date ${parsedDate}]`,
              preview: stylelessLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [stylelessLine],
            });
          } else {
            const goldDatedLine = `${indent}mark gold${restTrim ? ` ${restTrim}` : ""}${tagStr}${dateBracket}`;
            fixes.push({
              id: `fix:E011:date-gold:${d.line}`,
              label: `Use gold [date ${parsedDate}]`,
              preview: goldDatedLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [goldDatedLine],
            });
          }
          if (!restTrim) {
            const readLine = `${indent}read ${parsedDate}${tagStr}${brStr}`;
            fixes.push({
              id: `fix:E011:to-read:${d.line}`,
              label: "Change to read",
              preview: readLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [readLine],
            });
          }
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message:
              tags.length > 0 && !restTrim
                ? `Dates on 'mark' go in brackets: mark${tagStr} [date ${parsedDate}] — or use 'read' for a reading log.`
                : `Dates on 'mark' go in [date ${parsedDate}] brackets, or use 'read ${parsedDate}' for a reading log.`,
            fixes,
          });
          break;
        }

        // `mark none` without a #tag
        if (/^none$/i.test(badStyle) && tags.length === 0 && !restTrim) {
          const tagLine = `${indent}mark #bookmark${brStr}`;
          const goldLine = `${indent}mark gold${brStr}`;
          fixes.push(
            {
              id: `fix:E011:none-tag:${d.line}`,
              label: "Add #bookmark",
              preview: tagLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [tagLine],
            },
            {
              id: `fix:E011:none-gold:${d.line}`,
              label: "Use gold",
              preview: goldLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [goldLine],
            },
          );
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: "Styleless marks need at least one #tag (e.g. mark #bookmark), or choose a highlight color.",
            fixes,
          });
          break;
        }

        const mapped = resolveStyleAlias(badStyle) ?? "gold";
        const quoteCount = (rest.match(/(?<!\\)"/g) ?? []).length;
        const fixedRest =
          restTrim.startsWith('"') && quoteCount % 2 === 1 ? ` ${restTrim}"` : rest;
        const nextLine = `${indent}mark ${mapped}${fixedRest}${tagStr}${brStr}`;
        fixes.push({
          id: `fix:E011:map:${d.line}`,
          label: `Use ${mapped}`,
          preview: nextLine.trim(),
          startLine: d.line,
          endLine: d.line,
          replacement: [nextLine],
        });
        if (tags.length > 0 && !restTrim) {
          const stylelessLine = `${indent}mark${tagStr}${brStr}`;
          fixes.push({
            id: `fix:E011:styleless:${d.line}`,
            label: "Omit style",
            preview: stylelessLine.trim(),
            startLine: d.line,
            endLine: d.line,
            replacement: [stylelessLine],
          });
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: `Highlight styles are gold, blue, green, pink, purple, orange, and underline — or omit the style for a passage tag (mark #tag). Try '${mapped}' instead of '${badStyle}'.`,
          fixes,
        });
        break;
      }

      case "E012": {
        // Inside rule block: expected where / mark / tag
        const fixes: GuideFix[] = [];
        if (/^tag\s*$/i.test(trimmed)) {
          fixes.push({
            id: `fix:E012:tag:${d.line}`,
            label: "Use tag #study",
            preview: "tag #study",
            startLine: d.line,
            endLine: d.line,
            replacement: [`${indent}tag #study`],
          });
        } else if (/^#[A-Za-z]/.test(trimmed)) {
          const nextLine = `${indent}tag ${trimmed}`;
          fixes.push({
            id: `fix:E012:prefix-tag:${d.line}`,
            label: `Use tag ${trimmed}`,
            preview: nextLine.trim(),
            startLine: d.line,
            endLine: d.line,
            replacement: [nextLine],
          });
        } else {
          const style = resolveStyleAlias(trimmed.split(/\s+/)[0] ?? "");
          if (style) {
            const nextLine = `${indent}mark ${style}${trimmed.slice(trimmed.split(/\s+/)[0].length)}`;
            fixes.push({
              id: `fix:E012:mark:${d.line}`,
              label: `Use mark ${style}`,
              preview: nextLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [nextLine],
            });
          }
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: "Inside a rule, write 'where <filter>', 'mark <color>', or 'tag #name'.",
          example: "where ref in ROM.8 and strongs = G4151",
          fixes,
        });
        break;
      }

      case "E013": {
        // Malformed xref (e.g. `xref ROM.5.1`, `xref => ROM.5.1`)
        const norm = normalizeInlineInput(trimmed, todayIso);
        const fixes: GuideFix[] = [];
        if (norm && norm.kind === "xref") {
          const nextLine = `${indent}${norm.statement}`;
          fixes.push({
            id: `fix:E013:${d.line}`,
            label: `Use ${norm.statement}`,
            preview: norm.statement,
            startLine: d.line,
            endLine: d.line,
            replacement: [nextLine],
          });
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: "Connect cross-references with '->' (one-way) or '<->' (two-way), like 'xref -> ROM.5.1'.",
          example: "xref -> ROM.5.1 [rel parallel]",
          fixes,
        });
        break;
      }

      case "E014": {
        // Malformed note (missing quotes, unclosed quote, or inner quotes)
        const { core, tags, bracket } = splitTrailingTagsAndBracket(trimmed.replace(/^note\s+/i, ""));
        const fixes: GuideFix[] = [];
        const coreQuoteCount = (core.match(/(?<!\\)"/g) ?? []).length;
        if (core.startsWith('"') && coreQuoteCount === 1) {
          const formatted = formatNoteStatement(core.slice(1).trim(), tags, bracket);
          const nextLines = indentStatement(formatted, indent);
          fixes.push({
            id: `fix:E014:close:${d.line}`,
            label: "Close quote",
            preview: nextLines[0].trim(),
            startLine: d.line,
            endLine: d.line,
            replacement: nextLines,
          });
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: `Add a closing " at the end of this note.`,
            fixes,
          });
        } else {
          const clean = core.replace(/^"|"$/g, "").trim();
          const formatted = formatNoteStatement(clean || core, tags, bracket);
          const nextLines = indentStatement(formatted, indent);
          fixes.push({
            id: `fix:E014:wrap:${d.line}`,
            label: "Convert to note: block",
            preview: nextLines[0].trim(),
            startLine: d.line,
            endLine: d.line,
            replacement: nextLines,
          });
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: "Use a canonical 'note:' header with your prose indented on the next line.",
            fixes,
          });
        }
        break;
      }

      case "E015": {
        // Unknown statement inside @REF — most common place Bible note-takers write freely!
        // 1. Contiguous outline bullets (`- ...` or `* ...`) right under `@REF`
        if (/^[-*•]\s+/.test(trimmed)) {
          let endLine = d.line;
          for (let k = d.line; k < lines.length; k++) {
            const nextT = lines[k].trim();
            if (/^[-*•]\s+/.test(nextT) && getIndent(lines[k]).length >= indent.length) {
              endLine = k + 1;
              consumedLines.add(endLine);
            } else {
              break;
            }
          }
          const bulletCount = endLine - d.line + 1;
          const bulletLines = lines.slice(d.line - 1, endLine).map((l) => `${indent}  ${l.trim().replace(/^•\s+/, "- ")}`);
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: "Outline bullets belong inside a 'note:' block so they render as a structured margin note.",
            fixes: [
              {
                id: `fix:E015:bullets:${d.line}`,
                label: bulletCount > 1 ? `Wrap ${bulletCount} bullets in note:` : "Wrap in note:",
                preview: `note: → ${bulletLines[0].trim()}`,
                startLine: d.line,
                endLine,
                replacement: [`${indent}note:`, ...bulletLines],
              },
            ],
          });
          break;
        }

        // 2. Arrow-led cross-ref (`-> ROM.5.1` or `<-> GAL.4.6`)
        if (/^(->|<->|=>|<=>|→|↔)\s+/.test(trimmed)) {
          const norm = normalizeInlineInput(trimmed, todayIso);
          if (norm && norm.kind === "xref") {
            const nextLine = `${indent}${norm.statement}`;
            out.push({
              line: d.line,
              code: d.code,
              tone: "suggestion",
              message: "Cross-references start with 'xref' before the arrow.",
              fixes: [
                {
                  id: `fix:E015:xref:${d.line}`,
                  label: `Use ${norm.statement}`,
                  preview: norm.statement,
                  startLine: d.line,
                  endLine: d.line,
                  replacement: [nextLine],
                },
              ],
            });
            break;
          }
        }

        // 3. Bare Bible reference inside @REF (e.g. `  Rom 5:1`)
        const bareRef = parseRef(trimmed);
        if (bareRef) {
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: `Link ${humanRefLabel(bareRef.canonical)} as a cross-reference, or start a new @${bareRef.canonical} block.`,
            fixes: [
              {
                id: `fix:E015:ref-xref:${d.line}`,
                label: `Link as xref -> ${bareRef.canonical}`,
                preview: `xref -> ${bareRef.canonical}`,
                startLine: d.line,
                endLine: d.line,
                replacement: [`${indent}xref -> ${bareRef.canonical}`],
              },
              {
                id: `fix:E015:ref-block:${d.line}`,
                label: `Start @${bareRef.canonical}`,
                preview: `@${bareRef.canonical}`,
                startLine: d.line,
                endLine: d.line,
                replacement: [`@${bareRef.canonical}`],
              },
            ],
          });
          break;
        }

        // 4. Natural highlight verbs (`highlight blue "..."`, `hl gold`, `underline "..."`) or bare color (`yellow "..."`)
        const hlVerbM = /^(?:highlight|hl)\s+(.+)$/i.exec(trimmed);
        const firstWord = trimmed.split(/\s+/)[0] ?? "";
        const bareStyle = resolveStyleAlias(firstWord);
        if (hlVerbM || bareStyle) {
          const candidate = hlVerbM ? `mark ${hlVerbM[1]}` : `mark ${trimmed}`;
          const norm = normalizeInlineInput(candidate, todayIso);
          if (norm && norm.kind === "mark") {
            const nextLine = `${indent}${norm.statement}`;
            out.push({
              line: d.line,
              code: d.code,
              tone: "suggestion",
              message: "Use 'mark' to highlight verses or phrases.",
              fixes: [
                {
                  id: `fix:E015:mark:${d.line}`,
                  label: `Use ${norm.statement}`,
                  preview: norm.statement,
                  startLine: d.line,
                  endLine: d.line,
                  replacement: [nextLine],
                },
              ],
            });
            break;
          }
        }

        // 5. Plain prose note typed directly under `@REF`!
        const { core, tags, bracket } = splitTrailingTagsAndBracket(trimmed);
        const formatted = formatNoteStatement(core || trimmed, tags, bracket);
        const replacement = indentStatement(formatted, indent);
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: "This looks like a margin note — wrap it with 'note' so it appears beside the verse.",
          fixes: [
            {
              id: `fix:E015:note:${d.line}`,
              label: "Turn into note",
              preview: replacement[0].trim(),
              startLine: d.line,
              endLine: d.line,
              replacement,
            },
          ],
        });
        break;
      }

      case "E016": {
        const whereExpr = trimmed.replace(/^where\s+/i, "");
        const rawErr = d.message.replace(/^Invalid where expression:\s*/i, "");
        const guided = guideWhereClauseError(whereExpr, rawErr, d.line, indent);
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: guided.message,
          example: guided.example,
          fixes: guided.fixes,
        });
        break;
      }

      case "E017": {
        const fixes: GuideFix[] = [];
        if (/fenced draft block/i.test(d.message)) {
          // Stay completely quiet while the user is actively typing at or inside an open draft fence.
          if (options.activeLine !== undefined && options.activeLine >= d.line) {
            break;
          }
          const openDelim = /^:+/.exec(rawLine)?.[0] ?? ":::";
          fixes.push({
            id: `fix:E017:fence:${d.line}`,
            label: "Close draft fence",
            preview: openDelim,
            startLine: lines.length,
            endLine: lines.length,
            replacement: [lines[lines.length - 1] ?? "", openDelim],
          });
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: `Close this draft block with ${openDelim} on its own line to enable Convert.`,
            fixes,
          });
          break;
        }
        if (/Unterminated quote/i.test(d.message)) {
          const bracketIdx = rawLine.lastIndexOf("[");
          if (bracketIdx !== -1) {
            const nextLine = `${rawLine.slice(0, bracketIdx).trimEnd()}" ${rawLine.slice(bracketIdx)}`;
            fixes.push({
              id: `fix:E017:q:${d.line}`,
              label: "Close quote before [...]",
              preview: nextLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [nextLine],
            });
          }
        } else if (/Unmatched ']'/i.test(d.message) && rawLine.trimEnd().endsWith("]")) {
          const nextLine = rawLine.replace(/\]\s*$/, "");
          fixes.push({
            id: `fix:E017:br:${d.line}`,
            label: "Remove extra ]",
            preview: nextLine.trim(),
            startLine: d.line,
            endLine: d.line,
            replacement: [nextLine],
          });
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: "Every quote and metadata bracket needs a matching pair.",
          fixes,
        });
        break;
      }

      case "E018": {
        if (seenE018Lines.has(d.line)) break;
        seenE018Lines.add(d.line);
        const lineBadTokens = diagnostics
          .filter((item) => item.line === d.line && item.code === "E018")
          .map((item) => /token '([^']+)'/.exec(item.message)?.[1] ?? "")
          .filter(Boolean);
        const badTok = lineBadTokens[0] ?? (/token '([^']+)'/.exec(d.message)?.[1] ?? "");
        const fixes: GuideFix[] = [];
        if (lineBadTokens.length <= 1) {
          if (badTok && /^[A-Za-z][A-Za-z0-9_-]*$/.test(badTok)) {
            // Replace the unprefixed trailing token with `#token`
            const re = new RegExp(`(\\s)${badTok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`);
            const nextLine = rawLine.replace(re, `$1#${badTok}`);
            if (nextLine !== rawLine) {
              fixes.push({
                id: `fix:E018:tag:${d.line}:${badTok}`,
                label: `Make #${badTok}`,
                preview: nextLine.trim(),
                startLine: d.line,
                endLine: d.line,
                replacement: [nextLine],
              });
            }
          }
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: badTok
              ? `Tags start with '#' — prefix '${badTok}' as '#${badTok}', or keep extra words inside quotes.`
              : "Only #tags and trailing [metadata] belong after a statement.",
            fixes,
          });
        } else {
          const taggable = lineBadTokens.every((tok) => /^[A-Za-z][A-Za-z0-9_-]*$/.test(tok));
          if (taggable) {
            let nextLine = rawLine;
            for (const tok of lineBadTokens) {
              const re = new RegExp(`(\\s)${tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=\\s|$)`);
              nextLine = nextLine.replace(re, `$1#${tok}`);
            }
            if (nextLine !== rawLine) {
              fixes.push({
                id: `fix:E018:tags:${d.line}`,
                label: `Prefix ${lineBadTokens.length} tags`,
                preview: nextLine.trim(),
                startLine: d.line,
                endLine: d.line,
                replacement: [nextLine],
              });
            }
          }
          const shown = lineBadTokens.slice(0, 3).map((tok) => `'${tok}'`).join(", ");
          const extra = lineBadTokens.length > 3 ? ` (+${lineBadTokens.length - 3} more)` : "";
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: `Tags start with '#' — prefix ${shown}${extra} with '#', or keep extra words inside quotes.`,
            fixes,
          });
        }
        break;
      }

      case "E019": {
        const dtM = /date '([^']+)'/.exec(d.message);
        const badDt = dtM?.[1] ?? "";
        const { core: rawCore, tags: rawTags, bracket: existingBracket } = splitTrailingTagsAndBracket(
          rawLine.trim().replace(/^read\s+/i, ""),
        );
        const resolved = badDt ? resolveNaturalDate(badDt, todayIso) : (rawCore ? resolveNaturalDate(rawCore, todayIso) : todayIso);
        const fixes: GuideFix[] = [];
        if (resolved) {
          const tagSuffix = rawTags.length > 0 ? ` ${rawTags.join(" ")}` : "";
          const brSuffix = existingBracket ? ` ${existingBracket}` : "";
          const nextLine = badDt && rawLine.includes(badDt)
            ? rawLine.replace(badDt, resolved)
            : `${indent}read ${resolved}${tagSuffix}${brSuffix}`;
          fixes.push({
            id: `fix:E019:${d.line}`,
            label: `Use ${resolved}`,
            preview: nextLine.trim(),
            startLine: d.line,
            endLine: d.line,
            replacement: [nextLine],
          });
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: `Reading dates use YYYY-MM-DD (like ${todayIso}) so your history sorts cleanly.`,
          fixes,
        });
        break;
      }

      case "W002": {
        out.push({
          line: d.line,
          code: d.code,
          tone: "style",
          message: "Interleaf files work across any translation — remove top-level 'translation' and use [tr BSB] on specific quotes if needed.",
          fixes: [
            {
              id: `fix:W002:${d.line}`,
              label: "Remove translation header",
              startLine: d.line,
              endLine: d.line,
              replacement: [],
            },
          ],
        });
        break;
      }

      case "W003": {
        const canonM = /canonical form is '(@[^']+)'/.exec(d.message);
        const canonical = canonM?.[1];
        const rawRefM = /reference '(@[^']+)'/.exec(d.message);
        const rawRef = rawRefM?.[1];
        const nextLine = canonical && rawRef ? rawLine.replace(rawRef, canonical) : null;
        out.push({
          line: d.line,
          code: d.code,
          tone: "style",
          message: canonical
            ? `Readable shorthand — format as ${canonical} to keep references consistent across tools.`
            : "Format this reference into canonical USFM notation.",
          fixes: [
            nextLine
              ? {
                  id: `fix:W003:${d.line}`,
                  label: `Format as ${canonical}`,
                  preview: canonical ?? undefined,
                  startLine: d.line,
                  endLine: d.line,
                  replacement: [nextLine],
                }
              : {
                  id: `fix:W003:fmt:${d.line}`,
                  label: "Format references",
                  startLine: d.line,
                  endLine: d.line,
                  replacement: [],
                  kind: "format",
                },
          ],
        });
        break;
      }

      case "W004": {
        out.push({
          line: d.line,
          code: d.code,
          tone: "style",
          message: `${d.message}. Supported metadata keys: by, verified, rel, plan, date, and tr.`,
          fixes: [],
        });
        break;
      }

      case "W005": {
        const fixes: GuideFix[] = [];
        if (/^status\s+\S+$/.test(trimmed)) {
          fixes.push({
            id: `fix:W005:${d.line}`,
            label: "Remove status",
            startLine: d.line,
            endLine: d.line,
            replacement: [],
          });
        } else {
          const bm = /\s*\[([^\]]+)\]\s*$/.exec(rawLine);
          if (bm) {
            const kept = bm[1]
              .split(",")
              .map((p) => p.trim())
              .filter((p) => p && !/^status\s+/.test(p));
            const nextLine =
              kept.length > 0 ? `${rawLine.slice(0, bm.index)} [${kept.join(", ")}]` : rawLine.slice(0, bm.index);
            fixes.push({
              id: `fix:W005:${d.line}`,
              label: "Remove status",
              preview: nextLine.trim(),
              startLine: d.line,
              endLine: d.line,
              replacement: [nextLine],
            });
          }
        }
        out.push({
          line: d.line,
          code: d.code,
          tone: "style",
          message: "Trust is inferred automatically from 'by' and 'verified', so 'status' can be omitted.",
          fixes,
        });
        break;
      }

      case "W006": {
        out.push({
          line: d.line,
          code: d.code,
          tone: "style",
          message: "Add an indented line below 'note:' to start your outline.",
          example: "    - First point",
          fixes: [],
        });
        break;
      }

      case "W007": {
        // Closed draft blocks are signaled solely by the toolbar Convert button (not a syntax suggestion).
        break;
      }

      case "W001": {
        out.push({
          line: d.line,
          code: d.code,
          tone: "style",
          message: "Add at least two passages connected by '->' inside this chain.",
          example: "  GEN.3.15 -> ROM.8.3",
          fixes: [],
        });
        break;
      }

      default: {
        out.push({
          line: d.line,
          code: d.code,
          tone: d.severity === "warning" ? "style" : "suggestion",
          message: d.message,
          fixes: [],
        });
      }
    }
  }

  return out;
}

function buildTypingHint(
  trimmed: string,
  todayIso: string,
  meActor = "human:reader",
): { message: string; example?: string; fixes: Array<Omit<GuideFix, "startLine" | "endLine">> } | null {
  if (trimmed.startsWith("@")) {
    return {
      message: "Keep typing a passage reference — e.g. @ROM.8.1 or @ROM.8.1-4.",
      example: "@ROM.8.1",
      fixes: [],
    };
  }
  if (/^mark(?:\s+[a-z]+)?$/i.test(trimmed)) {
    return {
      message: "Add a highlight style: gold, blue, green, pink, purple, orange, or underline.",
      example: 'mark gold "phrase" #tag',
      fixes: [
        { id: "typ:mark-gold", label: "mark gold", replacement: ["  mark gold"] },
        { id: "typ:mark-blue", label: "mark blue", replacement: ["  mark blue"] },
      ],
    };
  }
  if (/^note:?$/i.test(trimmed)) {
    return {
      message: "Add a colon and indent your note text on the line below note:.",
      example: "note: #tag\n    Your thought",
      fixes: [{ id: "typ:note-outline", label: "Use note: block", replacement: ["  note:", "    "] }],
    };
  }
  if (/^note\s+"[^"]*$/i.test(trimmed) || /^mark\s+\S+\s+"[^"]*$/i.test(trimmed)) {
    return {
      message: 'Finish your text and close with ".',
      fixes: [],
    };
  }
  if (/^(?:xref|->|<->|-|<-)$/i.test(trimmed) || /^xref\s+(?:->|<->|-|<-)(?:\s+.*)?$/i.test(trimmed)) {
    return {
      message: "Add one or more target references, like xref -> ROM.5.1, JHN.3.18.",
      example: "xref -> ROM.5.1 [rel parallel]",
      fixes: [],
    };
  }
  if (/^read\b/i.test(trimmed)) {
    return {
      message: `Add the date you read this passage (YYYY-MM-DD).`,
      example: `read ${todayIso}`,
      fixes: [{ id: "typ:read-today", label: `Read today (${todayIso})`, replacement: [`  read ${todayIso}`] }],
    };
  }
  if (/^by\b/i.test(trimmed)) {
    return {
      message: "Choose an author kind: human:<id>, source:<id>, ai:<model>, or group:<id>.",
      example: `by ${meActor}`,
      fixes: [{ id: "typ:by-human", label: `by ${meActor}`, replacement: [`by ${meActor}`] }],
    };
  }
  if (/^v11n\b/i.test(trimmed)) {
    return {
      message: "Choose a versification: eng, org, or lxx.",
      example: "v11n eng",
      fixes: [],
    };
  }
  if (/^where\b/i.test(trimmed)) {
    return {
      message: "Finish the filter condition — e.g. where ref in ROM.8 and strongs = G4151.",
      example: "where ref in ROM.8 and strongs = G4151",
      fixes: [],
    };
  }
  return null;
}

export function applyGuideFix(
  source: string,
  fix: GuideFix,
  formatFn?: (s: string) => string,
  stampDate: string | null = defaultTodayIso(),
): string {
  if (fix.kind === "format") {
    return formatFn ? formatFn(source) : source;
  }
  if (fix.kind === "convert") {
    return source;
  }
  if (fix.kind === "prepend" || fix.startLine === 0) {
    return `${fix.replacement.join("\n")}\n${source}`;
  }
  const lines = source.split(/\r?\n/);
  const sIdx = Math.max(0, fix.startLine - 1);
  const count = Math.max(1, fix.endLine - fix.startLine + 1);
  lines.splice(sIdx, count, ...fix.replacement);
  let next = lines.join("\n");
  if (stampDate && fix.replacement.length > 0) {
    // Stamp bottom-to-top so multi-line expansions never shift earlier line indices.
    for (let ln = fix.startLine + fix.replacement.length - 1; ln >= fix.startLine; ln--) {
      next = stampStatementLineDateInSource(next, ln, stampDate);
    }
  }
  return next;
}

/**
 * Applies the primary 1-click fix for every non-overlapping suggestion cleanly
 * (bottom-to-top so line numbers never shift, prepends last).
 */
export function applyAllGuideFixes(
  source: string,
  guided: readonly GuidedDiagnostic[],
  formatFn?: (s: string) => string,
  stampDate: string | null = defaultTodayIso(),
): string {
  const actionable = guided
    .filter((g) => g.tone !== "typing" && g.fixes.length > 0)
    .map((g) => g.fixes[0]);

  if (actionable.length === 0) return source;

  const lineFixes = actionable
    .filter((f) => f.kind !== "prepend" && f.kind !== "format" && f.kind !== "convert" && f.startLine > 0)
    .sort((a, b) => b.startLine - a.startLine);

  let next = source;
  let lastStart = Number.POSITIVE_INFINITY;
  for (const fix of lineFixes) {
    if (fix.endLine >= lastStart) continue; // skip overlapping range safely
    next = applyGuideFix(next, fix, formatFn, stampDate);
    lastStart = fix.startLine;
  }

  for (const fix of actionable.filter((f) => f.kind === "prepend" || f.startLine === 0)) {
    next = applyGuideFix(next, fix, formatFn, stampDate);
  }
  if (formatFn) {
    next = formatFn(next);
  }
  return next;
}

// ---------------------------------------------------------------------------
// 3. Calm, Interactive Omnibox Query Coach (replaces red `.omni-err`)
// ---------------------------------------------------------------------------

export interface QuerySuggestionChip {
  readonly label: string;
  readonly query: string;
  readonly detail?: string;
}

export interface GuidedQuery {
  readonly tone: "typing" | "suggestion";
  readonly message: string;
  readonly chips: readonly QuerySuggestionChip[];
  readonly showFilterTip?: boolean;
}

export interface QueryGuideContext {
  readonly tags?: readonly string[];
  readonly actors?: readonly string[];
  readonly activeActor?: string;
}

/**
 * Turns any query parse/validation failure (or silent 0-match trap) into a gentle,
 * non-red writing guide with clickable suggestions via single-source Rust `wasm_guide_query`.
 */
export function guideQuery(
  rawQuery: string,
  error: string,
  provider: StudyProvider = emptyStudyProvider,
  ctx: QueryGuideContext = {},
): GuidedQuery {
  const res = callGuideQueryWasm(rawQuery, {
    error,
    activeActor: ctx.activeActor ?? "human:reader",
    tags: ctx.tags ?? [],
    provider,
  });
  return {
    tone: res.tone,
    message: res.message,
    chips: res.chips,
    ...(res.showFilterTip ? { showFilterTip: true } : {}),
  };
}
