import {
  BOOK_BY_CODE,
  BOOKS,
  humanRefLabel,
  parseRef,
  resolveBookCode,
} from "./bible";
import {
  appendRefToChainInSource,
  applyGuiReadToSource,
  formatActor,
  insertIntoRefBlock,
  parseDocument,
  sanitizeAuthorSlug,
  stampStatementLineDateInSource,
  todayIsoDate,
  type Diagnostic,
  type MarkStyle,
  type XrefRel,
} from "./parser";
import { emptyStudyProvider, type StudyProvider } from "./provider";
import {
  QUERY_TARGET_LIST,
  searchStrongsLexicon,
  VALID_GROUP_BY_FIELDS,
  VALID_ORDER_BY_FIELDS,
  type QueryTarget,
} from "./query";
import { engMaxVerse } from "./wasm-bridge";

const STYLES: readonly MarkStyle[] = [
  "gold",
  "blue",
  "green",
  "pink",
  "purple",
  "orange",
  "underline",
];

const RELS: readonly XrefRel[] = [
  "quotes",
  "alludes",
  "fulfills",
  "parallel",
  "contrasts",
  "see",
];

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

const QUERY_KNOWN_FIELDS = [
  "ref",
  "from",
  "to",
  "links",
  "scope",
  "book",
  "testament",
  "section",
  "by",
  "actor",
  "verified",
  "trusted",
  "style",
  "tag",
  "rel",
  "plan",
  "tr",
  "date",
  "kind",
  "file",
  "has",
  "bidirectional",
  "text",
  "word",
  "strongs",
  "entity",
] as const;

const QUERY_FIELD_SYNONYMS: Readonly<Record<string, string>> = {
  author: "by",
  who: "by",
  user: "by",
  source: "by",
  owner: "by",
  color: "style",
  colour: "style",
  highlight: "style",
  tags: "tag",
  label: "tag",
  topic: "tag",
  passage: "ref",
  verse: "ref",
  verses: "ref",
  chapter: "ref",
  scripture: "ref",
  words: "word",
  body: "text",
  content: "text",
  phrase: "text",
  quote: "text",
  note: "text",
  notes: "text",
  relation: "rel",
  relationship: "rel",
  translation: "tr",
  version: "tr",
  strong: "strongs",
  greek: "strongs",
  hebrew: "strongs",
  lemma: "strongs",
  type: "kind",
  person: "entity",
  people: "entity",
  name: "entity",
  when: "date",
  day: "date",
  year: "date",
  reading: "plan",
  layer: "file",
};

const QUERY_HAS_SYNONYMS: Readonly<Record<string, string>> = {
  notes: "note",
  comment: "note",
  comments: "note",
  questions: "question",
  q: "question",
  ask: "question",
  marks: "mark",
  highlights: "mark",
  highlighted: "mark",
  xrefs: "xref",
  links: "xref",
  link: "xref",
  crossref: "xref",
  reads: "read",
  history: "read",
  chains: "chain",
  backlinks: "backlink",
  proposed: "unverified",
  tags: "tag",
  tagged: "tag",
  quotes: "quote",
  quoted: "quote",
  plans: "plan",
  dates: "date",
  dated: "date",
  translation: "tr",
};

const QUERY_HAS_VALUES = [
  "any",
  "artifact",
  "mark",
  "highlight",
  "note",
  "question",
  "xref",
  "read",
  "ai",
  "unverified",
  "backlink",
  "chain",
  "tag",
  "quote",
  "plan",
  "date",
  "tr",
] as const;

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

export function resolveStyleAlias(raw: string): MarkStyle | null {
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
    return new Date().toISOString().slice(0, 10);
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

export function resolveNaturalDate(raw: string, todayIso = defaultTodayIso()): string | null {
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
export function diagnoseInvalidRef(rawRef: string, prefix = "@"): RefDiagnosis {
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
    .replace(/(?:^|[ \t]+)(#[A-Za-z][A-Za-z0-9_-]*)(?=\s|$)/g, (_, tag: string) => {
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

  // 4. `mark ...` (only when followed by a style/color alias OR quoted phrase — never hijacks "Mark of the Spirit...")
  const markM = /^mark\s+(.+)$/i.exec(trimmed);
  if (markM) {
    const { core, tags, bracket } = splitTrailingTagsAndBracket(markM[1]);
    const tagStr = tags.length > 0 ? ` ${tags.join(" ")}` : "";
    const brStr = bracket ? ` ${bracket}` : "";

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

  // 5. `read ...` (only when followed by recognizable dates / today / yesterday — never hijacks "Read this aloud...")
  const readM = /^read\s+(.+)$/i.exec(trimmed);
  if (readM) {
    const { core, bracket } = splitTrailingTagsAndBracket(readM[1]);
    const rawParts = core
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    const resolved: string[] = [];
    let allValid = rawParts.length > 0;
    for (const part of rawParts) {
      const iso = resolveNaturalDate(part, todayIso);
      if (!iso) {
        allValid = false;
        break;
      }
      resolved.push(iso);
    }
    if (allValid) {
      const brStr = bracket ? ` ${bracket}` : "";
      const stmt = `read ${resolved.join(", ")}${brStr}`;
      const planM = /\bplan\s+"([^"]+)"/.exec(bracket);
      const hasBy = /\bby\s+\S+/.test(bracket);
      return {
        kind: "read",
        statement: stmt,
        normalized: stmt !== trimmed,
        readDates: resolved,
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

  // 7. Plain margin note prose (default — zero friction!)
  const { core, tags, bracket } = splitTrailingTagsAndBracket(trimmed);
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
    return { text: "Add a style: gold, blue, green, pink, purple, orange, or underline.", preview: 'mark gold "phrase"' };
  }
  if (/^(xref|->|<->)$/i.test(t)) {
    return { text: "Add a reference to link.", preview: "xref -> ROM.5.1" };
  }
  if (/^read$/i.test(t)) {
    return { text: `Add a date or type "today" (${todayIso}).`, preview: `read ${todayIso}` };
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
  const trimmed = rawInput.trim();
  if (!trimmed) return source;
  const doc = parseDocument(source);
  const needBy = doc.header.by !== actor;

  const norm = normalizeInlineInput(trimmed);
  if (!norm) return source;

  if (norm.kind === "chain" && norm.chainName) {
    return appendRefToChainInSource(source, norm.chainName, ref, actor);
  }
  if (norm.kind === "read" && norm.readDates && norm.readDates.length === 1 && !norm.readHasBy) {
    return applyGuiReadToSource(source, ref, norm.readDates[0], norm.readPlan ?? null, actor);
  }

  const lines = norm.statement.split("\n");
  let first = lines[0];
  if (needBy && !/\bby\s+\S+/.test(first)) {
    const bm = /\s*\[([^\]]+)\]\s*$/.exec(first);
    first = bm
      ? `${first.slice(0, bm.index)} [${bm[1].trim()}, by ${actor}]`
      : `${first} [by ${actor}]`;
  }
  const probe = `by ${actor}\n\n@${ref}\n  ${first}${lines.length > 1 ? "\n    _" : ""}\n`;
  const stampedProbe = stampStatementLineDateInSource(probe, 4, todayIsoDate());
  const stampedFirst = stampedProbe.split("\n")[3] ?? `  ${first}`;
  const indented = [stampedFirst, ...lines.slice(1).map((l) => `    ${l.trim()}`)].join("\n");
  return insertIntoRefBlock(source, ref, indented);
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

const QUERY_NAMED_SCOPES: Readonly<Record<string, string>> = {
  ot: "OT",
  nt: "NT",
  dc: "DC",
  deuterocanon: "Deuterocanon",
  apocrypha: "Apocrypha",
  torah: "Torah",
  pentateuch: "Pentateuch",
  law: "Law",
  history: "History",
  wisdom: "Wisdom",
  poetry: "Poetry",
  prophets: "Prophets",
  "major prophets": "Major Prophets",
  "minor prophets": "Minor Prophets",
  gospels: "Gospels",
  acts: "Acts",
  epistles: "Epistles",
  "pauline epistles": "Pauline Epistles",
  pauline: "Pauline Epistles",
  "general epistles": "General Epistles",
  apocalyptic: "Apocalyptic",
};

const QUERY_KIND_ENUM = new Set(["mark", "xref", "note", "read", "chain"]);
const QUERY_STYLE_SET = new Set<string>(STYLES);
const QUERY_XREF_REL_SET = new Set<string>(RELS);

export interface NormalizedRefQuery {
  readonly query: string;
  readonly summary: string;
  readonly corrections: readonly {
    readonly field: string;
    readonly rawVal: string;
    readonly correctedClause: string;
    readonly label: string;
  }[];
}

function resolveActorShorthand(val: string, activeActor = "human:reader"): string | null {
  const low = val.toLowerCase();
  if (low === "ai" || low === "ai:*") return "ai:*";
  if (low === "human" || low === "human:*") return "human:*";
  if (low === "source" || low === "source:*") return "source:*";
  if (low === "tsk" || low === "source:tsk") return "source:tsk";
  if (low === "me" || low === "mine") return activeActor;
  if (/^(?:human|ai|source|group|rule):[^\s]+$/i.test(val)) return val;
  return null;
}

/**
 * Table-driven normalizer for casual Interleaf query syntax:
 * - `<target> in <ref>` without `where` (`notes in rom 8` → `notes where ref in ROM.8`)
 * - Bare `#tag` in `where` (`artifacts where #pneuma` → `artifacts where tag = #pneuma`)
 * - Omitted operators & shorthand values on any field (`ref romans` → `ref in ROM`,
 *   `has note` → `has = note`, `style gold` → `style = gold`, `by ai` → `by = ai:*`,
 *   `tag pneuma` → `tag = #pneuma`, `text grace` → `text ~ "grace"`,
 *   `strongs grace` / `strongs = grace` → `strongs = G5485`).
 * Returns `null` when nothing needed normalization.
 */
export function normalizeQueryClauses(
  rawQuery: string,
  provider: StudyProvider = emptyStudyProvider,
  activeActor = "human:reader",
): NormalizedRefQuery | null {
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  const corrections: Array<{
    field: string;
    rawVal: string;
    correctedClause: string;
    label: string;
  }> = [];

  let working = trimmed;

  // 1. `<target> in <ref>` without `where` (e.g. `notes in rom 8`, `marks in psalms 51`, `verses in ot`)
  const targetInM =
    /^(verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\s+in\s+([^\s()"=<>!~][^()"=<>!~]*?)(?=\s+(?:and|or|group\s+by|order\s+by|limit)\b|$)/i.exec(
      working,
    );
  if (targetInM) {
    const tgt = targetInM[1].toLowerCase();
    const rawVal = targetInM[2].trim();
    const named = QUERY_NAMED_SCOPES[rawVal.toLowerCase()];
    const parsed = named ? null : parseRef(rawVal);
    const canonical = named ?? parsed?.canonical ?? null;
    if (canonical) {
      const label = named ?? humanRefLabel(canonical);
      const correctedClause = `ref in ${canonical}`;
      corrections.push({ field: "ref", rawVal, correctedClause, label });
      working = `${tgt} where ${correctedClause}${working.slice(targetInM[0].length)}`;
    }
  }

  // 2. Bare `#tag` inside `where` (`artifacts where #pneuma` -> `artifacts where tag = #pneuma`)
  working = working.replace(
    /(^|\b(?:where|and|or|not)\s+|\(\s*)(#[A-Za-z][A-Za-z0-9_-]*)(?=\s|$|\))/gi,
    (_full, prefix: string, tag: string) => {
      const correctedClause = `tag = ${tag}`;
      corrections.push({ field: "tag", rawVal: tag, correctedClause, label: tag });
      return `${prefix}${correctedClause}`;
    },
  );

  // 2b. Arrow clauses with casual scope aliases (`xrefs where rom 8 -> isa 53`, `xrefs where -> isa 53`)
  const hasLeadingTargetWhere = /^(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\s+where\b/i.test(working);
  const arrowNormRe = hasLeadingTargetWhere
    ? /(\b(?:where|and|or|not)\s+|\(\s*)([^\s()"=<>!~][^()"=<>!~]*?)?\s*(<->|->|--)\s*([^\s()"=<>!~][^()"=<>!~]*?)(?=\s+(?:and|or|group\s+by|order\s+by|limit)\b|\s*\)|$)/gi
    : /(^|\b(?:where|and|or|not)\s+|\(\s*)([^\s()"=<>!~][^()"=<>!~]*?)?\s*(<->|->|--)\s*([^\s()"=<>!~][^()"=<>!~]*?)(?=\s+(?:and|or|group\s+by|order\s+by|limit)\b|\s*\)|$)/gi;
  working = working.replace(
    arrowNormRe,
    (full, prefix: string, rawLhs: string | undefined, arrow: string, rawRhs: string) => {
      const normSide = (raw: string): { canonical: string; label: string } | null => {
        const t = raw.trim();
        if (!t) return null;
        if (t === "*") return { canonical: "*", label: "*" };
        const named = QUERY_NAMED_SCOPES[t.toLowerCase()];
        if (named) return { canonical: named, label: named };
        const p = parseRef(t);
        if (p) return { canonical: p.canonical, label: humanRefLabel(p.canonical) };
        return null;
      };
      const lhsTrim = rawLhs?.trim() ?? "";
      const rhsTrim = rawRhs.trim();
      const lhsNorm = lhsTrim ? normSide(lhsTrim) : null;
      const rhsNorm = normSide(rhsTrim);
      if ((lhsTrim && !lhsNorm) || !rhsNorm) return full;
      const correctedClause = lhsNorm
        ? `${lhsNorm.canonical} ${arrow} ${rhsNorm.canonical}`
        : `${arrow} ${rhsNorm.canonical}`;
      const originalClause = lhsTrim
        ? `${lhsTrim} ${arrow} ${rhsTrim}`.replace(/\s+/g, " ")
        : `${arrow} ${rhsTrim}`.replace(/\s+/g, " ");
      if (originalClause === correctedClause) return full;
      corrections.push({
        field: arrow,
        rawVal: originalClause,
        correctedClause,
        label: lhsNorm ? `${lhsNorm.label} ${arrow} ${rhsNorm.label}` : `${arrow} ${rhsNorm.label}`,
      });
      return `${prefix}${correctedClause}`;
    },
  );

  // 3. Field clauses with omitted operator or shorthand value
  const next = working.replace(
    /(^|\b(?:where|and|or|not)\s+|\(\s*)(ref|from|to|links|strongs|text(?:\[[A-Za-z0-9_-]{2,12}\])?|word(?:\[[A-Za-z0-9_-]{2,12}\])?|tag|by|verified|has|style|rel|trusted|kind|testament|section|plan)\s+(?:(not\s+in|not\s+contains|contains|in|!=|!~|=|~)\s+)?([^\s()"=<>!~][^()"=<>!~]*?|"[^"]*")(?=\s+(?:and|or|contains|not\s+contains|group\s+by|order\s+by|limit)\b|\s*\)|$)/gi,
    (full, prefix: string, rawField: string, rawOp: string | undefined, rawVal: string) => {
      const valTrim = rawVal.trim();
      if (!valTrim) return full;
      const valLow = valTrim.toLowerCase();
      if (valLow === "in" || valLow === "not" || valLow === "not in") return full;

      const field = rawField.toLowerCase();
      const opLow = rawOp ? rawOp.replace(/\s+/g, " ").toLowerCase() : null;

      if (field === "has") {
        const negWordM = /^(no|not)\s+(.+)$/i.exec(valTrim);
        const isNeg = opLow === "!=" || Boolean(negWordM);
        const isInvalidForm = opLow === "~" || negWordM?.[1].toLowerCase() === "not";
        const wordRaw = (negWordM ? negWordM[2] : valTrim).trim().toLowerCase();
        const mapped = (QUERY_HAS_VALUES as readonly string[]).includes(wordRaw)
          ? wordRaw
          : QUERY_HAS_SYNONYMS[wordRaw] ?? null;
        if (!mapped || (mapped === wordRaw && !isInvalidForm)) return full;
        const correctedClause = isNeg ? `has no ${mapped}` : `has ${mapped}`;
        corrections.push({
          field: "has",
          rawVal: valTrim,
          correctedClause,
          label: isNeg ? `no ${mapped}` : mapped,
        });
        return `${prefix}${correctedClause}`;
      }

      let nextOp: string | null = null;
      let nextVal: string | null = null;
      let label: string | null = null;

      if (field === "ref" || field === "from" || field === "to" || field === "links") {
        const namedScope = QUERY_NAMED_SCOPES[valLow];
        const parsed = namedScope ? null : parseRef(valTrim);
        const canonical = namedScope ?? parsed?.canonical ?? null;
        if (!canonical) return full;
        const isExactVerse = Boolean(parsed && parsed.verseStart !== null && parsed.verseEnd === parsed.verseStart);
        nextOp = !opLow || opLow === "~" ? "in" : opLow === "=" && !isExactVerse ? "in" : opLow;
        nextVal = canonical;
        label = namedScope ?? humanRefLabel(canonical);
      } else if (field === "strongs") {
        if (/^[GH]\d+$/i.test(valTrim)) {
          if (opLow) return full;
          nextOp = "=";
          nextVal = valTrim.toUpperCase();
          label = nextVal;
        } else if (!opLow || opLow === "=" || opLow === "!=") {
          const hit = searchStrongsLexicon(valTrim.replace(/^"|"$/g, ""), provider, 1)[0];
          if (!hit) return full;
          nextOp = opLow ?? "=";
          nextVal = hit.code;
          label = `${hit.gloss.split(",")[0]?.trim() ?? hit.code} (${hit.code})`;
        } else {
          return full;
        }
      } else if (field.startsWith("text")) {
        if (opLow) return full;
        nextOp = "contains";
        nextVal = valTrim.startsWith('"') || valTrim.startsWith("/") ? valTrim : `"${valTrim}"`;
        label = nextVal;
      } else if (field.startsWith("word")) {
        if (opLow) return full;
        nextOp = "=";
        nextVal = valTrim;
        label = nextVal;
      } else if (field === "tag") {
        if (opLow && valTrim.startsWith("#")) return full;
        if (opLow && opLow !== "=" && opLow !== "!=") return full;
        if (!/^[#A-Za-z][A-Za-z0-9_-]*$/.test(valTrim)) return full;
        nextOp = opLow ?? "=";
        nextVal = valTrim.startsWith("#") ? valTrim : `#${valTrim}`;
        label = nextVal;
      } else if (field === "by") {
        if (opLow) return full;
        const actor = resolveActorShorthand(valTrim, activeActor);
        if (!actor) return full;
        nextOp = "=";
        nextVal = actor;
        label = actor;
      } else if (field === "verified") {
        if (opLow) return full;
        const ver =
          valLow === "none" || valLow === "any" ? valLow : resolveActorShorthand(valTrim, activeActor);
        if (!ver) return full;
        nextOp = "=";
        nextVal = ver;
        label = ver;
      } else if (field === "style") {
        if (opLow) return full;
        if (!QUERY_STYLE_SET.has(valLow)) return full;
        nextOp = "=";
        nextVal = valLow;
        label = valLow;
      } else if (field === "rel") {
        if (opLow) return full;
        if (!QUERY_XREF_REL_SET.has(valLow)) return full;
        nextOp = "=";
        nextVal = valLow;
        label = valLow;
      } else if (field === "trusted") {
        if (opLow) return full;
        if (valLow !== "true" && valLow !== "false") return full;
        nextOp = "=";
        nextVal = valLow;
        label = valLow;
      } else if (field === "kind") {
        if (opLow) return full;
        if (!QUERY_KIND_ENUM.has(valLow)) return full;
        nextOp = "=";
        nextVal = valLow;
        label = valLow;
      } else if (field === "testament") {
        if (opLow) return full;
        if (valLow !== "ot" && valLow !== "nt") return full;
        nextOp = "=";
        nextVal = valLow.toUpperCase();
        label = nextVal;
      } else if (field === "section") {
        if (opLow) return full;
        const sec = QUERY_NAMED_SCOPES[valLow];
        if (!sec || sec === "OT" || sec === "NT" || sec === "DC") return full;
        nextOp = "=";
        nextVal = sec;
        label = sec;
      } else if (field === "plan") {
        if (opLow) return full;
        nextOp = "=";
        nextVal = valTrim.startsWith('"') ? valTrim : `"${valTrim}"`;
        label = nextVal;
      }

      if (!nextOp || !nextVal || !label) return full;

      const fieldOut = field.startsWith("text[") ? rawField : field;
      const correctedClause = `${fieldOut} ${nextOp} ${nextVal}`;
      const originalClause = `${rawField} ${rawOp ? `${rawOp} ` : ""}${valTrim}`.replace(/\s+/g, " ");
      if (originalClause === correctedClause) return full;

      corrections.push({
        field: fieldOut,
        rawVal: valTrim,
        correctedClause,
        label,
      });
      return `${prefix}${correctedClause}`;
    },
  );

  if (corrections.length === 0 || next === trimmed) return null;

  const first = corrections[0];
  const summary =
    corrections.length === 1
      ? `Parsed '${first.rawVal}' → ${first.correctedClause}`
      : `Normalized ${corrections.length} filters into canonical syntax`;

  return { query: next, summary, corrections };
}

export const normalizeQueryRefClauses = normalizeQueryClauses;

function guideWhereClauseError(
  whereExpr: string,
  error: string,
  lineNum: number,
  indent: string,
): { message: string; example?: string; fixes: GuideFix[] } {
  const fixes: GuideFix[] = [];

  // Casual clause shorthand (e.g. `where ref romans`, `where has note`, `where style gold`)
  const refNorm = normalizeQueryClauses(whereExpr);
  if (refNorm) {
    const nextLine = `${indent}where ${refNorm.query}`;
    const first = refNorm.corrections[0];
    fixes.push({
      id: `where-bcv:${lineNum}`,
      label: `Use ${first.correctedClause}`,
      preview: nextLine.trim(),
      startLine: lineNum,
      endLine: lineNum,
      replacement: [nextLine],
    });
    return {
      message: `${refNorm.summary} (${first.label}).`,
      fixes,
    };
  }

  // Unknown field typo / synonym
  const unkM = /Unknown query field '([^']+)'/i.exec(error);
  if (unkM) {
    const bad = unkM[1];
    const mapped = QUERY_FIELD_SYNONYMS[bad.toLowerCase()] ?? closestMatch(bad, QUERY_KNOWN_FIELDS, 2);
    if (mapped) {
      const fixedExpr = whereExpr.replace(new RegExp(`\\b${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`), mapped);
      const nextLine = `${indent}where ${fixedExpr}`;
      fixes.push({
        id: `where-field:${lineNum}`,
        label: `Use ${mapped}`,
        preview: nextLine.trim(),
        startLine: lineNum,
        endLine: lineNum,
        replacement: [nextLine],
      });
      return {
        message: `Did you mean '${mapped}' instead of '${bad}'?`,
        fixes,
      };
    }
  }

  // `~` on ref/from/to -> `in`
  const tildeRefM = /Operator '~' is not supported on '(ref|from|to|links)'/i.exec(error);
  if (tildeRefM) {
    const field = tildeRefM[1];
    const fixedExpr = whereExpr.replace(new RegExp(`\\b${field}\\s*~\\s*`, "i"), `${field} in `);
    const nextLine = `${indent}where ${fixedExpr}`;
    fixes.push({
      id: `where-in:${lineNum}`,
      label: `Use ${field} in`,
      preview: nextLine.trim(),
      startLine: lineNum,
      endLine: lineNum,
      replacement: [nextLine],
    });
    return {
      message: `Use '${field} in' to match books, chapters, or passage ranges.`,
      fixes,
    };
  }

  // Unknown `has` value
  const hasM = /Unknown 'has' value '([^']+)'/i.exec(error);
  if (hasM) {
    const bad = hasM[1];
    const mapped = QUERY_HAS_SYNONYMS[bad.toLowerCase()] ?? closestMatch(bad, QUERY_HAS_VALUES, 2);
    if (mapped) {
      const fixedExpr = whereExpr.replace(new RegExp(`\\b${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`), mapped);
      const nextLine = `${indent}where ${fixedExpr}`;
      fixes.push({
        id: `where-has:${lineNum}`,
        label: `Use has ${mapped}`,
        preview: nextLine.trim(),
        startLine: lineNum,
        endLine: lineNum,
        replacement: [nextLine],
      });
      return {
        message: `Try '${mapped}' instead of '${bad}' with 'has'.`,
        fixes,
      };
    }
  }

  // Unterminated string
  if (/Unterminated string literal/i.test(error)) {
    const nextLine = `${indent}where ${whereExpr}"`;
    fixes.push({
      id: `where-quote:${lineNum}`,
      label: "Close quote",
      preview: nextLine.trim(),
      startLine: lineNum,
      endLine: lineNum,
      replacement: [nextLine],
    });
    return {
      message: `Close the quoted phrase with " to finish this filter.`,
      fixes,
    };
  }

  // Range op on non-range field
  const rangeM = /Range operator '([^']+)' is only supported on date, ref, from, or to \(got '([^']+)'\)/i.exec(error);
  if (rangeM) {
    const fixedExpr = whereExpr.replace(new RegExp(`\\b${rangeM[2]}\\s*${rangeM[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), `${rangeM[2]} =`);
    const nextLine = `${indent}where ${fixedExpr}`;
    fixes.push({
      id: `where-eq:${lineNum}`,
      label: `Use ${rangeM[2]} =`,
      preview: nextLine.trim(),
      startLine: lineNum,
      endLine: lineNum,
      replacement: [nextLine],
    });
    return {
      message: `Use '=' to match '${rangeM[2]}' (range comparisons work on dates and Bible refs).`,
      fixes,
    };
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
        const mapped = resolveStyleAlias(badStyle) ?? "gold";
        const quoteCount = (rest.match(/(?<!\\)"/g) ?? []).length;
        const fixedRest =
          rest.trim().startsWith('"') && quoteCount % 2 === 1 ? ` ${rest.trim()}"` : rest;
        const nextLine = `${indent}mark ${mapped}${fixedRest}${tagStr}${brStr}`;
        fixes.push({
          id: `fix:E011:map:${d.line}`,
          label: `Use ${mapped}`,
          preview: nextLine.trim(),
          startLine: d.line,
          endLine: d.line,
          replacement: [nextLine],
        });
        out.push({
          line: d.line,
          code: d.code,
          tone: "suggestion",
          message: `Highlight styles are gold, blue, green, pink, purple, orange, and underline — try '${mapped}' instead of '${badStyle}'.`,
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
          fixes.push({
            id: `fix:E017:fence:${d.line}`,
            label: "Close draft fence",
            preview: "```",
            startLine: lines.length,
            endLine: lines.length,
            replacement: [lines[lines.length - 1] ?? "", "```"],
          });
          out.push({
            line: d.line,
            code: d.code,
            tone: "suggestion",
            message: "Close this draft block with ``` on its own line to enable Convert.",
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
        const resolved = badDt ? resolveNaturalDate(badDt, todayIso) : todayIso;
        const fixes: GuideFix[] = [];
        if (resolved) {
          const nextLine = badDt && rawLine.includes(badDt)
            ? rawLine.replace(badDt, resolved)
            : `${indent}read ${resolved}`;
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
        out.push({
          line: d.line,
          code: d.code,
          tone: "style",
          message: "Draft block ready — convert to proposed @REF entries offline (review in Triage).",
          fixes: [
            {
              id: `fix:W007:convert:${d.line}`,
              label: "Convert draft",
              startLine: d.line,
              endLine: d.line,
              replacement: [],
              kind: "convert",
            },
          ],
        });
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

function starterChipsForTarget(target: string, ctx: QueryGuideContext): QuerySuggestionChip[] {
  const firstTag = ctx.tags?.[0] ?? "#justification";
  const me = ctx.activeActor ?? "human:reader";
  switch (target) {
    case "notes":
      return [
        { label: "in Romans 8", query: "notes where ref in ROM.8" },
        { label: `tag ${firstTag}`, query: `notes where tag = ${firstTag}` },
        { label: 'contains "grace"', query: 'notes where text ~ "grace"' },
        { label: "AI notes", query: "notes where by = ai:*" },
      ];
    case "marks":
      return [
        { label: "gold highlights", query: "marks where style = gold" },
        { label: "in Romans 8", query: "marks where ref in ROM.8" },
        { label: `tag ${firstTag}`, query: `marks where tag = ${firstTag}` },
        { label: "group by style", query: "marks group by style" },
      ];
    case "xrefs":
      return [
        { label: "NT → OT", query: "xrefs where NT -> OT" },
        { label: "fulfills", query: "xrefs where rel = fulfills" },
        { label: "by TSK", query: "xrefs where by = source:tsk" },
        { label: "group by rel", query: "xrefs group by rel" },
      ];
    case "reads":
      return [
        { label: "read in 2026", query: "reads where date = 2026-*" },
        { label: 'plan "Church 2026"', query: 'reads where plan = "Church 2026"' },
        { label: "in Romans", query: "reads where ref in ROM" },
      ];
    case "chapters":
      return [
        { label: "unread in Romans", query: "chapters where ref in ROM and has no read" },
        { label: "read chapters", query: "chapters where has read" },
      ];
    case "artifacts":
      return [
        { label: "unverified AI", query: "artifacts where by = ai:* and verified = none" },
        { label: "my notes & marks", query: `artifacts where by = ${me}` },
        { label: `tag ${firstTag}`, query: `artifacts where tag = ${firstTag}` },
      ];
    default:
      return [
        { label: "grace (G5485)", query: "verses where strongs = G5485" },
        { label: "Spirit in Rom 8", query: "verses where ref in ROM.8 and strongs = G4151" },
        { label: "with notes", query: "verses where has note" },
        { label: 'text ~ "condemnation"', query: 'verses where text ~ "condemnation"' },
      ];
  }
}

function fieldValueChips(
  prefix: string,
  field: string,
  op: string,
  provider: StudyProvider,
  ctx: QueryGuideContext,
): QuerySuggestionChip[] {
  const f = field.toLowerCase();
  const base = prefix.trimEnd();
  if (f === "strongs") {
    return searchStrongsLexicon("", provider, 4).map((s) => ({
      label: `${s.gloss.split(",")[0]?.trim() ?? s.code} (${s.code})`,
      query: `${base} ${s.code}`,
    }));
  }
  if (f === "ref" || f === "from" || f === "to" || f === "links") {
    return [
      { label: "ROM.8", query: `${base} ROM.8` },
      { label: "ROM", query: `${base} ROM` },
      { label: "OT", query: `${base} OT` },
      { label: "NT", query: `${base} NT` },
    ];
  }
  if (f === "style") {
    return ["gold", "blue", "green", "pink", "underline"].map((st) => ({
      label: st,
      query: `${base} ${st}`,
    }));
  }
  if (f === "rel") {
    return RELS.slice(0, 5).map((r) => ({ label: r, query: `${base} ${r}` }));
  }
  if (f === "has") {
    return ["note", "mark", "xref", "read", "ai"].map((v) => ({
      label: v,
      query: `${base} ${v}`,
    }));
  }
  if (f === "by") {
    const me = ctx.activeActor ?? "human:reader";
    return [me, "ai:*", "source:tsk"].map((a) => ({
      label: a,
      query: `${base} ${a}`,
    }));
  }
  if (f === "verified") {
    const me = ctx.activeActor ?? "human:reader";
    return ["none", me, "human:*"].map((v) => ({
      label: v,
      query: `${base} ${v}`,
    }));
  }
  if (f === "trusted") {
    return ["true", "false"].map((v) => ({ label: v, query: `${base} ${v}` }));
  }
  if (f === "tag") {
    return (ctx.tags && ctx.tags.length > 0 ? ctx.tags.slice(0, 4) : ["#justification", "#spirit", "#chesed"]).map(
      (t) => ({ label: t, query: `${base} ${t}` }),
    );
  }
  if (f === "text" || f.startsWith("text[")) {
    const useOp = op === "~" ? "" : "";
    void useOp;
    return [
      { label: '"grace"', query: `${base} "grace"` },
      { label: '"Spirit"', query: `${base} "Spirit"` },
      { label: '"condemnation"', query: `${base} "condemnation"` },
    ];
  }
  if (f === "date") {
    return ["2026-*", "2025-*"].map((d) => ({ label: d, query: `${base} ${d}` }));
  }
  return [];
}

/**
 * Turns any query parse/validation failure into a gentle, non-red writing guide
 * with clickable suggestions that immediately lead the user to working syntax.
 */
export function guideQuery(
  rawQuery: string,
  error: string,
  provider: StudyProvider = emptyStudyProvider,
  ctx: QueryGuideContext = {},
): GuidedQuery {
  const q = rawQuery.trim();
  const targetM = /^(verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\b/i.exec(q);
  const target: QueryTarget = (targetM?.[1].toLowerCase() as QueryTarget) ?? "verses";

  // 1. Mid-typing right after `where`
  if (/^(?:verses|chapters|marks|xrefs|notes|reads|artifacts|chains)\s+where$/i.test(q)) {
    return {
      tone: "typing",
      message: `Add a filter to narrow your ${target}, or pick one below.`,
      chips: starterChipsForTarget(target, ctx),
      showFilterTip: true,
    };
  }

  // 2. Mid-typing right after `and`, `or`, `not` (never repeat a clause already in the query!)
  if (/\b(?:and|or|not)$/i.test(q)) {
    const qLow = q.toLowerCase();
    const me = ctx.activeActor ?? "human:reader";
    const candidates = [
      { label: "ref in ROM.8", field: "ref" },
      { label: "strongs = G4151", field: "strongs" },
      { label: "has note", field: "has" },
      { label: `by = ${me}`, field: "by" },
      { label: "trusted = true", field: "trusted" },
    ];
    const chips: QuerySuggestionChip[] = candidates
      .filter((c) => {
        if (qLow.includes(c.label.toLowerCase())) return false;
        if (c.field === "has") return !/\bhas\s+(?:no\b|[a-z(]|=|!=|in\b)/i.test(qLow);
        return !new RegExp(`\\b${c.field}\\s+(?:=|!=|in|~)`, "i").test(qLow);
      })
      .slice(0, 3)
      .map((c) => ({ label: c.label, query: `${q} ${c.label}` }));
    return {
      tone: "typing",
      message: "Continue with another filter condition.",
      chips: chips.length > 0 ? chips : [{ label: "trusted = true", query: `${q} trusted = true` }],
    };
  }

  // 2a. Mid-typing right after `has`, `has no`, or an arrow (`->`, `<->`, `--`)
  const hasNeedValM = /Expected a value after '(has(?:\s+no)?)'/i.exec(error);
  if (hasNeedValM && (/\bhas$/i.test(q) || /\bhas\s+no$/i.test(q))) {
    const phrase = hasNeedValM[1].toLowerCase();
    if (phrase === "has no" && /\bhas\s+no$/i.test(q)) {
      const trailingSpace = /\s$/.test(rawQuery);
      if (!trailingSpace) {
        const baseHas = q.replace(/\bno$/i, "").trimEnd();
        return {
          tone: "typing",
          message: "Finish 'has note', or add a space for 'has no read', 'has no note', etc.",
          chips: [
            { label: "has note", query: `${baseHas} note` },
            { label: "has no read", query: `${q} read` },
            { label: "has no note", query: `${q} note` },
            { label: "has no mark", query: `${q} mark` },
          ],
        };
      }
      return {
        tone: "typing",
        message: "Pick what the passage should not have — e.g. has no read or has no note.",
        chips: ["read", "note", "mark", "xref", "ai"].map((v) => ({ label: v, query: `${q} ${v}` })),
      };
    }
    return {
      tone: "typing",
      message: "Pick what the passage should have — e.g. has note, has read, or has no read.",
      chips: [
        ...["note", "mark", "xref", "read", "ai"].map((v) => ({ label: v, query: `${q} ${v}` })),
        { label: "no read", query: `${q} no read` },
      ],
    };
  }

  const arrowNeedScopeM = /Expected a passage scope after '(<->|->|--)'/i.exec(error);
  if (arrowNeedScopeM && /(?:<->|->|--)$/.test(q)) {
    const arrow = arrowNeedScopeM[1];
    return {
      tone: "typing",
      message: `Add a target scope after '${arrow}' — e.g. OT, NT, ISA.53, or * for any passage.`,
      chips: ["OT", "NT", "ISA.53", "ROM.8", "*"].map((sc) => ({ label: sc, query: `${q} ${sc}` })),
    };
  }

  // 2b. Table-driven normalization for casual shorthand (`verses where ref romans`, `verses where has notes`,
  // `verses where text grace`, `verses where strongs grace`, `notes in rom 8`, `artifacts where #pneuma`)
  const clauseNorm = normalizeQueryClauses(q, provider, ctx.activeActor ?? "human:reader");
  if (clauseNorm) {
    const first = clauseNorm.corrections[0];
    return {
      tone: "suggestion",
      message: `${clauseNorm.summary} (${first.label}).`,
      chips: [{ label: clauseNorm.query, query: clauseNorm.query }],
    };
  }

  // 2c. Mid-word typing right after `has ` / `has no ` (e.g. `verses where has n` or `chapters where has no r`)
  const hasPrefixM = /\b(has(?:\s+no)?)\s+([a-z]+)$/i.exec(q);
  if (hasPrefixM && /Unknown 'has' value/i.test(error)) {
    const hasLead = hasPrefixM[1].toLowerCase();
    const partial = hasPrefixM[2].toLowerCase();
    const base = q.slice(0, q.length - partial.length);
    const pool = hasLead === "has no" ? ["read", "note", "question", "mark", "xref", "ai", "unverified", "backlink", "chain", "any"] : [...QUERY_HAS_VALUES, "no"];
    const matches = pool.filter((v) => v.startsWith(partial) && v !== partial);
    if (matches.length > 0) {
      return {
        tone: "typing",
        message: `Continue typing after '${hasLead}'.`,
        chips: matches.slice(0, 5).map((v) => ({
          label: v === "no" ? "no read" : v,
          query: v === "no" ? `${base}no read` : `${base}${v}`,
        })),
      };
    }
  }

  // 3. Mid-typing right after `<field>` (expecting operator)
  const opMissM = /Expected operator .* after '([^']+)'/i.exec(error);
  if (opMissM) {
    const rawField = opMissM[1];
    const fLow = rawField.toLowerCase();
    // Trim any stray partial operator token after `rawField` (e.g. `verses where ref i` -> `verses where ref`)
    const fieldEsc = rawField.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const baseQ = q.replace(new RegExp(`(\\b${fieldEsc})(?:\\s+[^\\s]+)?$`, "i"), "$1");
    // Check if the user actually mistyped a field name before typing an operator
    const syn = QUERY_FIELD_SYNONYMS[fLow];
    if (syn && !(QUERY_KNOWN_FIELDS as readonly string[]).includes(fLow)) {
      const fixedPrefix = baseQ.replace(new RegExp(`\\b${fieldEsc}$`), syn);
      return {
        tone: "suggestion",
        message: `Use '${syn}' instead of '${rawField}'.`,
        chips: [
          {
            label: `${syn} ${syn === "ref" ? "in ROM.8" : syn === "text" ? '~ "grace"' : "= ..."}`,
            query: `${fixedPrefix} ${syn === "ref" ? "in ROM.8" : syn === "text" ? '~ "grace"' : "= "}`,
          },
        ],
      };
    }

    // Scope typed as LHS of an arrow under xrefs (e.g. `xrefs where NT` or `xrefs where ROM.8`)
    if (
      target === "xrefs" &&
      !(QUERY_KNOWN_FIELDS as readonly string[]).includes(fLow) &&
      (QUERY_NAMED_SCOPES[fLow] !== undefined || parseRef(rawField) !== null)
    ) {
      const lhsCanon = QUERY_NAMED_SCOPES[fLow] ?? parseRef(rawField)?.canonical ?? rawField;
      const fixedBase = baseQ.replace(new RegExp(`\\b${fieldEsc}$`), lhsCanon);
      const defaultRhs = lhsCanon === "OT" ? "NT" : "OT";
      return {
        tone: "typing",
        message: `Add '->' (directed, includes <->), '<->' (bidirectional), or '--' (either direction) after '${lhsCanon}'.`,
        chips: [
          { label: `${lhsCanon} -> ${defaultRhs}`, query: `${fixedBase} -> ${defaultRhs}` },
          { label: `${lhsCanon} <-> ${defaultRhs}`, query: `${fixedBase} <-> ${defaultRhs}` },
          { label: `${lhsCanon} -- *`, query: `${fixedBase} -- *` },
        ],
      };
    }

    const opChips: QuerySuggestionChip[] =
      fLow === "ref" || fLow === "from" || fLow === "to" || fLow === "links"
        ? [
            { label: `${rawField} in ROM.8`, query: `${baseQ} in ROM.8` },
            { label: `${rawField} in OT`, query: `${baseQ} in OT` },
            { label: `${rawField} in NT`, query: `${baseQ} in NT` },
          ]
        : fLow.startsWith("text")
          ? [
              { label: `${rawField} contains "grace"`, query: `${baseQ} contains "grace"` },
              { label: `${rawField} ~ "Spirit"`, query: `${baseQ} ~ "Spirit"` },
            ]
          : fLow.startsWith("word")
            ? [
                { label: `${rawField} = "sin"`, query: `${baseQ} = "sin"` },
                { label: `${rawField} = faith*`, query: `${baseQ} = faith*` },
              ]
            : [
                { label: `${rawField} =`, query: `${baseQ} = ` },
                { label: `${rawField} !=`, query: `${baseQ} != ` },
              ];
    return {
      tone: "typing",
      message:
        fLow === "ref" || fLow === "from" || fLow === "to"
          ? `Add 'in' to match a book or chapter (e.g. ${rawField} in ROM.8), or '=' for one exact verse.`
          : fLow.startsWith("text")
            ? `Use 'contains' or '~' to search text — e.g. ${rawField} contains "grace".`
            : fLow.startsWith("word")
              ? `Use '=' or 'in' for whole-word search — e.g. ${rawField} = "sin" or ${rawField} in (faith, works).`
              : `Add an operator like '=' or '!=' after '${rawField}'.`,
      chips: opChips,
    };
  }

  // 4. Mid-typing right after `<field> <op>` (expecting value)
  const valMissM = /Expected value after '([^ ]+) ([^']+)'/i.exec(error);
  if (valMissM) {
    const field = valMissM[1];
    const op = valMissM[2];
    const chips = fieldValueChips(q, field, op, provider, ctx);
    const msg =
      field.toLowerCase() === "strongs"
        ? "Type an English word like grace or spirit, or pick a Strong's code below."
        : field.toLowerCase() === "ref" || field.toLowerCase() === "from" || field.toLowerCase() === "to"
          ? "Add a book, chapter, or testament like ROM.8, OT, or NT."
          : `Add a value for '${field}'.`;
    return { tone: "typing", message: msg, chips };
  }

  // 5. Mid-typing `group`, `group by` / `order`, `order by` / `limit`
  if (/\bgroup$/i.test(q)) {
    return {
      tone: "typing",
      message: "Add 'by' and choose how to group these results.",
      chips: ["book", "by", "tag", "date"].map((f) => ({
        label: `group by ${f}`,
        query: `${q} by ${f}`,
      })),
    };
  }
  if (/\bgroup\s+by$/i.test(q)) {
    return {
      tone: "typing",
      message: "Choose how to group these results.",
      chips: ["book", "chapter", "by", "tag", "date", "style", "rel"].slice(0, 5).map((f) => ({
        label: f,
        query: `${q} ${f}`,
      })),
    };
  }
  if (/\border$/i.test(q)) {
    return {
      tone: "typing",
      message: "Add 'by' and choose a field to sort by.",
      chips: ["ref", "date desc", "by", "book"].map((f) => ({ label: `order by ${f}`, query: `${q} by ${f}` })),
    };
  }
  if (/\border\s+by$/i.test(q)) {
    return {
      tone: "typing",
      message: "Choose a field to sort by.",
      chips: ["ref", "date desc", "by", "book"].map((f) => ({ label: f, query: `${q} ${f}` })),
    };
  }
  if (/\blimit$/i.test(q)) {
    return {
      tone: "typing",
      message: "Add a number of results to show.",
      chips: ["10", "25", "50"].map((n) => ({ label: n, query: `${q} ${n}` })),
    };
  }

  // 6. Unterminated string / regex / paren
  if (/Unterminated string literal/i.test(error)) {
    return {
      tone: "typing",
      message: `Add a closing " to search that phrase.`,
      chips: [{ label: `${q}"`, query: `${q}"` }],
    };
  }
  if (/Unterminated regex literal/i.test(error)) {
    return {
      tone: "typing",
      message: "Close the pattern with /i to run a case-insensitive search.",
      chips: [{ label: `${q}/i`, query: `${q}/i` }],
    };
  }
  if (/Expected closing '\)'/i.test(error)) {
    return {
      tone: "typing",
      message: "Close the parenthesis with ')' to complete the group.",
      chips: [{ label: `${q})`, query: `${q})` }],
    };
  }

  // 7. Casual words right after target without `where` (e.g. `notes romans 8`, `notes grace`, `notes #spirit`)
  const unexpAfterTarget = /Unexpected tokens '([^']+)' after '([^']+)'/i.exec(error);
  if (unexpAfterTarget) {
    const rest = unexpAfterTarget[1].trim();
    const tgt = unexpAfterTarget[2].toLowerCase();
    const chips: QuerySuggestionChip[] = [];

    const refCandidate = rest.replace(/^in\s+/i, "").trim();
    const asRef = parseRef(refCandidate);
    if (asRef) {
      chips.push({ label: `${tgt} where ref in ${asRef.canonical}`, query: `${tgt} where ref in ${asRef.canonical}` });
      return {
        tone: "suggestion",
        message: `Add 'where ref in' to filter ${tgt} by ${humanRefLabel(asRef.canonical)}.`,
        chips,
      };
    }

    if (/^#[A-Za-z]/.test(rest)) {
      chips.push({ label: `${tgt} where tag = ${rest}`, query: `${tgt} where tag = ${rest}` });
      return {
        tone: "suggestion",
        message: `Add 'where tag =' to filter ${tgt} by ${rest}.`,
        chips,
      };
    }

    const strongsHit = searchStrongsLexicon(rest, provider, 2);
    chips.push({ label: `${tgt} where text ~ "${rest}"`, query: `${tgt} where text ~ "${rest}"` });
    for (const s of strongsHit) {
      if (tgt === "verses") {
        chips.push({
          label: `${s.gloss.split(",")[0]?.trim() ?? s.code} (${s.code})`,
          query: `verses where strongs = ${s.code}`,
        });
      }
    }
    return {
      tone: "suggestion",
      message: `Add 'where' between '${tgt}' and your filter.`,
      chips,
      showFilterTip: true,
    };
  }

  // 8. Unknown field typo or synonym
  const unkFieldM = /Unknown query field '([^']+)'/i.exec(error);
  if (unkFieldM) {
    const bad = unkFieldM[1];
    const mapped = QUERY_FIELD_SYNONYMS[bad.toLowerCase()] ?? closestMatch(bad, QUERY_KNOWN_FIELDS, 2);
    if (mapped) {
      const fixed = q.replace(new RegExp(`\\b${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`), mapped);
      return {
        tone: "suggestion",
        message: `Try '${mapped}' instead of '${bad}'.`,
        chips: [{ label: fixed, query: fixed }],
      };
    }
  }

  // 9. Unknown group by / order by field
  const unkGroupM = /Unknown 'group by' field '([^']+)'/i.exec(error);
  if (unkGroupM) {
    const bad = unkGroupM[1];
    const validArr = Array.from(VALID_GROUP_BY_FIELDS);
    const mapped = QUERY_FIELD_SYNONYMS[bad.toLowerCase()] ?? closestMatch(bad, validArr, 2);
    const chips: QuerySuggestionChip[] = [];
    if (mapped && VALID_GROUP_BY_FIELDS.has(mapped)) {
      const fixed = q.replace(new RegExp(`\\b${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`), mapped);
      chips.push({ label: fixed, query: fixed });
    }
    for (const f of ["book", "by", "tag", "date"]) {
      if (f !== mapped) {
        const alt = q.replace(/\bgroup\s+by\s+\S+$/i, `group by ${f}`);
        chips.push({ label: `group by ${f}`, query: alt });
      }
    }
    return {
      tone: "suggestion",
      message: mapped ? `Try grouping by '${mapped}' instead of '${bad}'.` : `Choose a valid grouping field like book, by, tag, or date.`,
      chips: chips.slice(0, 4),
    };
  }

  const unkOrderM = /Unknown 'order by' field '([^']+)'/i.exec(error);
  if (unkOrderM) {
    const bad = unkOrderM[1];
    const validArr = Array.from(VALID_ORDER_BY_FIELDS);
    const mapped = QUERY_FIELD_SYNONYMS[bad.toLowerCase()] ?? closestMatch(bad, validArr, 2);
    const chips: QuerySuggestionChip[] = [];
    if (mapped && VALID_ORDER_BY_FIELDS.has(mapped)) {
      const fixed = q.replace(new RegExp(`\\b${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`), mapped);
      chips.push({ label: fixed, query: fixed });
    }
    return {
      tone: "suggestion",
      message: mapped ? `Try sorting by '${mapped}' instead of '${bad}'.` : "Sort by ref, date, by, book, kind, or title.",
      chips: chips.length > 0 ? chips : [{ label: "order by ref", query: q.replace(/\border\s+by\s+.*$/i, "order by ref") }],
    };
  }

  // 10. Operator mismatches (`ref ~`, `date ~`, `style >=`, `style in gold`, unknown `has`/`style` value)
  const tildeRefM = /Operator '(?:~|!~)' is not supported on '(ref|from|to|links)'/i.exec(error);
  if (tildeRefM) {
    const field = tildeRefM[1];
    const fixed = q.replace(new RegExp(`\\b${field}\\s*(?:!~|~|not\\s+contains|contains)\\s*`, "i"), `${field} in `);
    return {
      tone: "suggestion",
      message: `Use '${field} in' for books, chapters, and passage ranges.`,
      chips: [{ label: fixed, query: fixed }],
    };
  }

  if (/Operator '(?:~|!~)' is not supported on 'date'/i.test(error)) {
    const fixed = q.replace(/\bdate\s*(?:~|contains)\s*"?(\d{4}(?:-\d{2})?)"?/i, "date = $1-*");
    return {
      tone: "suggestion",
      message: "Use '=' with a wildcard (e.g. date = 2026-*) or range operators ('>=', '<=') on dates.",
      chips: [{ label: fixed, query: fixed }],
    };
  }

  const badStyleM = /Unknown 'style' value '([^']+)'/i.exec(error);
  if (badStyleM) {
    const bad = badStyleM[1];
    const mapped = STYLE_ALIASES[bad.toLowerCase()];
    if (mapped) {
      const fixed = q.replace(new RegExp(`\\b${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"), mapped);
      return {
        tone: "suggestion",
        message: `Use '${mapped}' instead of '${bad}' for highlight style.`,
        chips: [{ label: fixed, query: fixed }],
      };
    }
  }

  const rangeOpM = /Range operator '([^']+)' is only supported on date, ref, from, or to \(got '([^']+)'\)/i.exec(error);
  if (rangeOpM) {
    const fixed = q.replace(
      new RegExp(`\\b${rangeOpM[2]}\\s*${rangeOpM[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
      `${rangeOpM[2]} =`,
    );
    return {
      tone: "suggestion",
      message: `Use '=' to match '${rangeOpM[2]}' (range comparisons work on dates and refs).`,
      chips: [{ label: fixed, query: fixed }],
    };
  }

  const listOpM = /Operator '(in|not in)' on '([^']+)' expects a parenthesized list/i.exec(error);
  if (listOpM) {
    const field = listOpM[2];
    const fixedEq = q.replace(new RegExp(`\\b${field}\\s+${listOpM[1]}\\s+`, "i"), `${field} ${listOpM[1] === "in" ? "=" : "!="} `);
    return {
      tone: "suggestion",
      message: `Use '=' for one value, or parentheses for a list like ${field} in (a, b).`,
      chips: [{ label: fixedEq, query: fixedEq }],
    };
  }

  const hasValM = /Unknown 'has' value '([^']+)'/i.exec(error);
  if (hasValM) {
    const bad = hasValM[1];
    const mapped = QUERY_HAS_SYNONYMS[bad.toLowerCase()] ?? closestMatch(bad, QUERY_HAS_VALUES, 2);
    if (mapped) {
      const badEsc = bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const fixed = q
        .replace(new RegExp(`\\bhas\\s*=\\s*${badEsc}\\b`, "i"), `has ${mapped}`)
        .replace(new RegExp(`\\bhas\\s*!=\\s*${badEsc}\\b`, "i"), `has no ${mapped}`)
        .replace(new RegExp(`\\b${badEsc}\\b`), mapped);
      return {
        tone: "suggestion",
        message: `Use '${mapped}' instead of '${bad}' with 'has'.`,
        chips: [{ label: fixed, query: fixed }],
      };
    }
  }

  // 11. Unknown target typo (e.g. `verse where ...` -> `verses where ...`)
  const unkTargetM = /Unknown query target '([^']+)'/i.exec(error);
  if (unkTargetM) {
    const bad = unkTargetM[1];
    const mapped = closestMatch(bad, QUERY_TARGET_LIST, 2);
    if (mapped) {
      const fixed = q.replace(new RegExp(`^${bad.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`), mapped);
      return {
        tone: "suggestion",
        message: `Did you mean '${mapped}'?`,
        chips: [{ label: fixed, query: fixed }],
      };
    }
  }

  // Fallback calm guidance + starter chips
  return {
    tone: "suggestion",
    message: "Try a filter below, or click + Filter to build one step by step.",
    chips: starterChipsForTarget(target, ctx),
    showFilterTip: true,
  };
}
