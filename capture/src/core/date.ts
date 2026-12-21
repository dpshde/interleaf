/**
 * Zero-dependency deterministic note-date extractor for Interleaf Capture.
 *
 * Extracts ISO-8601 (`YYYY-MM-DD`) dates written on study notes, headings,
 * metadata lines, or filenames (e.g. `12/20/2026`, `Oct 19, 2026`, `2026-12-20`,
 * `20 Dec 2026`, `12/20/26`, `HV 12-20`, `20261220_101532`) while rejecting
 * Scripture references, verse/chapter ranges, fractions, and invalid calendar dates.
 */

const MIN_YEAR = 1900;
const MAX_YEAR = 2100;

const MONTH_MAP: Readonly<Record<string, number>> = {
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

const MONTH_PATTERN =
  "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";

const ISO_YMD_RE = /(?<![0-9A-Za-z/.-])((?:19|20)\d{2})([-/.])(\d{1,2})\2(\d{1,2})(?![0-9/:.-])/g;
const MONTH_DAY_YEAR_RE = new RegExp(
  `\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,\\s*|\\s+)((?:19|20)\\d{2})\\b`,
  "gi",
);
const DAY_MONTH_YEAR_RE = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?(?:\\s*,\\s*|\\s+)((?:19|20)\\d{2})\\b`,
  "gi",
);
const NUMERIC_SLASH_Y_RE =
  /(?<![0-9A-Za-z/:.-])(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*((?:19|20)\d{2}|\d{2})(?![0-9/:.-])/g;
const NUMERIC_DELIM_Y_RE =
  /(?<![0-9A-Za-z/:.-])(\d{1,2})([.-])(\d{1,2})\2((?:19|20)\d{2}|\d{2})(?![0-9/:.-])/g;
const COMPACT_YMD_RE = /(?<!\d)((?:199\d|20\d{2}))(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)/g;
const MONTH_DAY_RE = new RegExp(
  `\\b(${MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![0-9A-Za-z:-])`,
  "gi",
);
const DAY_MONTH_RE = new RegExp(
  `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})\\.?(?![0-9A-Za-z])`,
  "gi",
);
const YEARLESS_SLASH_RE = /(?<![0-9A-Za-z/:.-])(\d{1,2})\/(\d{1,2})(?![0-9/:.-])/g;
const YEARLESS_HYPHEN_RE = /(?<![0-9A-Za-z/:.-])(\d{1,2})-(\d{1,2})(?![0-9/:.-])/g;

// Canonical USFM reference shape (used only to mask already-canonical tokens when no engine masker is passed)
const USFM_TOKEN_RE = /@?(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d{1,3}(?:[-.]\d{1,3})*/g;

const VERSION_OR_REF_PREFIX_RE =
  /(?:^|[\s([{-])(?:version|ver|rev|release|build|v|vv|ch|chap|chapter|verse|verses)\.?\s*$/i;

const RANGE_OR_UNIT_PREFIX_RE =
  /(?:^|[\s([{-])(?:part|pt|pts|page|pages|pg|pp|week|wk|wks|lesson|lessons|session|sessions|day|days|ch|chap|chapter|chapters|v|vv|verse|verses|psalm|psalms|vol|volume|section|sec|no|num|episode|ep|unit|module|step|item|point|q|score|rating)\.?\s*#?\s*$/i;

const HYPHEN_RANGE_PREFIX_RE =
  /(?:^|[\s([{-])(?:part|pt|pts|page|pages|pg|pp|week|wk|wks|lesson|lessons|session|sessions|day|days|ch|chap|chapter|chapters|v|vv|verse|verses|psalm|psalms|vol|volume|section|sec|no|num|episode|ep|unit|module|step|item|point|q|score|rating|notes?|sermons?|studies?|books?|passages?|readings?)\.?\s*#?\s*$/i;

const FRACTION_FOLLOW_RE =
  /^\s*(?:of|cup|cups|tsp|tbsp|inch|inches|ft|mi|mile|miles|lb|lbs|oz|hour|hours|hr|hrs|min|mins|sec|secs|percent|%)\b/i;

const WEEKDAY_RE =
  /\b(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?\b/gi;

export interface NoteDateExtractOptions {
  /** Reference ISO date (`YYYY-MM-DD`, typically today) used to resolve yearless dates like `Dec 20` or `12/20`. */
  readonly referenceDateIso: string;
  /** Optional ref masker backed by `interleaf-core`'s 85-book catalog so Scripture refs never parse as dates. */
  readonly maskRefs?: (text: string) => string;
  /** Allow yearless numeric `M/D` (e.g. `12/20`). */
  readonly allowYearlessSlash?: boolean;
  /** Allow yearless numeric `M-D` (e.g. `HV 12-20` in filename/title or bare date line). */
  readonly allowYearlessHyphen?: boolean;
  /** Allow compact 8-digit `YYYYMMDD` (e.g. Supernote `20261220_101532` filename). */
  readonly allowCompactYmd?: boolean;
}

export interface NoteDateMatch {
  readonly iso: string;
  readonly index: number;
  readonly length: number;
  readonly raw: string;
}

/** Local calendar date as ISO `YYYY-MM-DD` (avoids late-evening UTC rollover in browsers). */
export function localTodayIso(now: Date = new Date()): string {
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y: number, m: number): number {
  if (m < 1 || m > 12) return 0;
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  if (m === 4 || m === 6 || m === 9 || m === 11) return 30;
  return 31;
}

function formatIsoDate(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || y < MIN_YEAR || y > MAX_YEAR) return null;
  if (!Number.isInteger(m) || m < 1 || m > 12) return null;
  if (!Number.isInteger(d) || d < 1 || d > daysInMonth(y, m)) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function expandYear(rawYear: string): number {
  const n = Number.parseInt(rawYear, 10);
  if (rawYear.length === 4) return n;
  return n <= 69 ? 2000 + n : 1900 + n;
}

function isoToUtcDays(iso: string): number {
  const [y, m, d] = iso.split("-").map((n) => Number.parseInt(n, 10));
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function resolveYearlessDate(month: number, day: number, referenceDateIso: string): string | null {
  const refMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(referenceDateIso);
  const refYear = refMatch ? Number.parseInt(refMatch[1], 10) : new Date().getUTCFullYear();
  const refDays = refMatch ? isoToUtcDays(referenceDateIso) : Math.floor(Date.now() / 86_400_000);
  // Allow up to 7 days ahead (timezone differences / upcoming Sunday notes);
  // dates further ahead belong to the prior calendar year (e.g. scanning "12/20" on Jan 3).
  const maxFutureDays = refDays + 7;

  for (let offset = 0; offset <= 4; offset++) {
    const cand = formatIsoDate(refYear - offset, month, day);
    if (!cand) continue;
    if (isoToUtcDays(cand) <= maxFutureDays) return cand;
  }
  return null;
}

function resolveNumericMonthDay(a: number, b: number): [number, number] {
  if (a > 12 && b <= 12) return [b, a];
  return [a, b];
}

function maskForDateScan(text: string, maskRefs?: (text: string) => string): string {
  const step1 = maskRefs ? maskRefs(text) : text;
  return step1.replace(USFM_TOKEN_RE, (m) => " ".repeat(m.length));
}

function firstValidMatch(
  cleaned: string,
  re: RegExp,
  parse: (m: RegExpExecArray, before: string, after: string) => string | null,
): NoteDateMatch | null {
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cleaned)) !== null) {
    const before = cleaned.slice(0, m.index);
    const after = cleaned.slice(m.index + m[0].length);
    const iso = parse(m, before, after);
    if (iso) {
      return { iso, index: m.index, length: m[0].length, raw: m[0] };
    }
  }
  return null;
}

/** Find the first valid calendar date in `text` (masking Scripture refs first) and return match span + ISO date. */
export function matchNoteDate(text: string, options: NoteDateExtractOptions): NoteDateMatch | null {
  if (!text || text.length < 3) return null;
  const cleaned = maskForDateScan(text, options.maskRefs);

  // 1. ISO / YYYY-first (2026-12-20, 2026/12/20, 2026.12.20)
  const p1 = firstValidMatch(cleaned, ISO_YMD_RE, (m) =>
    formatIsoDate(Number.parseInt(m[1], 10), Number.parseInt(m[3], 10), Number.parseInt(m[4], 10)),
  );
  if (p1) return p1;

  // 2. Month-name Day Year (Oct 19, 2026; Dec. 20th, 2026; December 20 2026)
  const p2 = firstValidMatch(cleaned, MONTH_DAY_YEAR_RE, (m) => {
    const month = MONTH_MAP[m[1].toLowerCase()];
    return month ? formatIsoDate(Number.parseInt(m[3], 10), month, Number.parseInt(m[2], 10)) : null;
  });
  if (p2) return p2;

  // 3. Day Month-name Year (20 Dec 2026; 20th December, 2026)
  const p3 = firstValidMatch(cleaned, DAY_MONTH_YEAR_RE, (m) => {
    const month = MONTH_MAP[m[2].toLowerCase()];
    return month ? formatIsoDate(Number.parseInt(m[3], 10), month, Number.parseInt(m[1], 10)) : null;
  });
  if (p3) return p3;

  // 4a. Numeric 3-part slash (12/20/2026, 12 / 20 / 2026, 12/20/26, 20/12/2026)
  const p4a = firstValidMatch(cleaned, NUMERIC_SLASH_Y_RE, (m) => {
    const [month, day] = resolveNumericMonthDay(Number.parseInt(m[1], 10), Number.parseInt(m[2], 10));
    return formatIsoDate(expandYear(m[3]), month, day);
  });
  if (p4a) return p4a;

  // 4b. Numeric 3-part hyphen or dot (12-20-2026, 12-20-26, 12.20.2026, 20.12.2026)
  const p4b = firstValidMatch(cleaned, NUMERIC_DELIM_Y_RE, (m, before) => {
    if (m[2] === "." && VERSION_OR_REF_PREFIX_RE.test(before)) return null;
    const [month, day] = resolveNumericMonthDay(Number.parseInt(m[1], 10), Number.parseInt(m[3], 10));
    return formatIsoDate(expandYear(m[4]), month, day);
  });
  if (p4b) return p4b;

  // 5. Compact 8-digit YYYYMMDD (filenames like Supernote 20261220_101532)
  if (options.allowCompactYmd) {
    const p5 = firstValidMatch(cleaned, COMPACT_YMD_RE, (m) =>
      formatIsoDate(Number.parseInt(m[1], 10), Number.parseInt(m[2], 10), Number.parseInt(m[3], 10)),
    );
    if (p5) return p5;
  }

  // 6. Yearless Month-name Day (Dec 20, December 20th, Oct. 19)
  const p6 = firstValidMatch(cleaned, MONTH_DAY_RE, (m) => {
    const month = MONTH_MAP[m[1].toLowerCase()];
    return month ? resolveYearlessDate(month, Number.parseInt(m[2], 10), options.referenceDateIso) : null;
  });
  if (p6) return p6;

  // 7. Yearless Day Month-name (20 Dec, 20th December)
  const p7 = firstValidMatch(cleaned, DAY_MONTH_RE, (m) => {
    const month = MONTH_MAP[m[2].toLowerCase()];
    return month ? resolveYearlessDate(month, Number.parseInt(m[1], 10), options.referenceDateIso) : null;
  });
  if (p7) return p7;

  // 8. Yearless numeric slash (12/20)
  if (options.allowYearlessSlash) {
    const p8 = firstValidMatch(cleaned, YEARLESS_SLASH_RE, (m, before, after) => {
      if (RANGE_OR_UNIT_PREFIX_RE.test(before) || FRACTION_FOLLOW_RE.test(after)) return null;
      const [month, day] = resolveNumericMonthDay(Number.parseInt(m[1], 10), Number.parseInt(m[2], 10));
      return resolveYearlessDate(month, day, options.referenceDateIso);
    });
    if (p8) return p8;
  }

  // 9. Yearless numeric hyphen (HV 12-20 in title/filename or bare date line)
  if (options.allowYearlessHyphen) {
    const p9 = firstValidMatch(cleaned, YEARLESS_HYPHEN_RE, (m, before, after) => {
      if (HYPHEN_RANGE_PREFIX_RE.test(before) || FRACTION_FOLLOW_RE.test(after)) return null;
      const [month, day] = resolveNumericMonthDay(Number.parseInt(m[1], 10), Number.parseInt(m[2], 10));
      return resolveYearlessDate(month, day, options.referenceDateIso);
    });
    if (p9) return p9;
  }

  return null;
}

/** Extract an ISO `YYYY-MM-DD` date from a note metadata/header/title string, or `null`. */
export function extractNoteDateIso(text: string, options: NoteDateExtractOptions): string | null {
  return matchNoteDate(text, options)?.iso ?? null;
}

/**
 * Extract an ISO date ONLY when it appears as an explicit leading datestamp prefix
 * on a line (e.g. `12/20/2026 - Peter ran to the tomb`, `Oct 19, 2026: ...`).
 * Safe to run on span 0 without stealing historical dates mentioned mid-sentence.
 */
export function extractLeadingDatePrefixIso(text: string, options: NoteDateExtractOptions): string | null {
  const trimmed = text.trimStart();
  const cleaned = maskForDateScan(trimmed, options.maskRefs);
  const match = matchNoteDate(trimmed, {
    ...options,
    allowYearlessSlash: true,
    allowYearlessHyphen: false,
    allowCompactYmd: false,
  });
  if (!match) return null;
  // Allow optional "Date:" or weekday prefix right before the date
  const prefix = cleaned
    .slice(0, match.index)
    .replace(WEEKDAY_RE, "")
    .replace(/\bdate\b/gi, "")
    .replace(/[\s,:\-–—|()[\]]+/g, "");
  if (prefix.length > 0) return null;
  const after = cleaned.slice(match.index + match.length);
  if (after.trim().length === 0 || /^\s*(?:[-–—:|•)\]])/.test(after)) {
    return match.iso;
  }
  return null;
}

/**
 * Strip a detected date token from `text` (used to check whether a header like
 * `"Highview Church - Luke 24 - Dec 20, 2026"` is still a concise passage heading).
 */
export function stripNoteDateText(text: string, options: NoteDateExtractOptions): string {
  const match = matchNoteDate(text, options);
  if (!match) return text;
  const startIdx =
    text.slice(match.index, match.index + match.length) === match.raw
      ? match.index
      : text.indexOf(match.raw);
  if (startIdx < 0) return text;
  const before = text.slice(0, startIdx).replace(/[\s,:\-–—|(\[]+$/, "");
  const after = text.slice(startIdx + match.raw.length).replace(/^[\s,:\-–—|)\]]+/, "");
  return `${before} ${after}`.replace(/\s+/g, " ").trim();
}

/**
 * Return `true` if `text` (which has zero detected Scripture refs) is a standalone date
 * or short dated metadata/title line (e.g. `"12/20/2026"`, `"Sunday, Dec 20, 2026"`,
 * `"Oct 19, 2026 - Morning study"`, `"Date: 2026-12-20"`), rather than study prose.
 */
export function isStandaloneMetadataDateLine(
  text: string,
  options: { referenceDateIso: string; maskRefs?: (text: string) => string },
): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 72) return false;
  const isBareHyphenDate = /^\d{1,2}-\d{1,2}$/.test(trimmed);
  const cleaned = maskForDateScan(trimmed, options.maskRefs);
  const match = matchNoteDate(trimmed, {
    referenceDateIso: options.referenceDateIso,
    maskRefs: options.maskRefs,
    allowYearlessSlash: true,
    allowYearlessHyphen: isBareHyphenDate,
    allowCompactYmd: false,
  });
  if (!match) return false;

  // Strip the matched date, optional weekday, optional "Date:" label, and surrounding punctuation
  const withoutDate = `${cleaned.slice(0, match.index)} ${cleaned.slice(match.index + match.length)}`
    .replace(WEEKDAY_RE, " ")
    .replace(/\bdate\b/gi, " ")
    .replace(/^[\s\-*•:,–—|()[\]]+|[\s:,–—|()[\].]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  // Pure date line (e.g. "12/20/2026", "Sunday, Dec 20, 2026", "Date: 2026-12-20")
  if (withoutDate.length === 0) return true;

  // Short dated header/title metadata (e.g. "Oct 19, 2026 - Morning study") — never bullets, quotes, or multi-sentence prose
  if (/^[-*•"“‘]/.test(trimmed)) return false;
  if (/[.!?]\s+\S/.test(trimmed) || /[?!]$/.test(trimmed)) return false;
  const words = trimmed.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w));
  return words.length <= 8;
}
