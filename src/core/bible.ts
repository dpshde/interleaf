import { engMaxVerse } from "./wasm-bridge";

export type Testament = "OT" | "NT" | "DC";
export type Section =
  | "Torah"
  | "History"
  | "Wisdom"
  | "Prophets"
  | "Gospels"
  | "Acts"
  | "Epistles"
  | "Apocalyptic"
  | "Deuterocanon";

export type Translation = "BSB" | "KJV";
export type Versification = "eng" | "org" | "lxx" | "cath";

export interface BookMeta {
  readonly code: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly testament: Testament;
  readonly section: Section;
  readonly chapters: number;
  readonly order: number;
}

export interface VerseEntry {
  readonly ref: string;
  readonly book: string;
  readonly chapter: number;
  readonly verse: number;
  readonly text: Record<Translation, string>;
  readonly entities: readonly string[];
  readonly strongs: readonly string[];
}

export interface StrongsEntry {
  readonly code: string;
  readonly lemma: string;
  readonly translit: string;
  readonly gloss: string;
}

export type ChapterBlock =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "para"; readonly poetry: boolean; readonly verses: readonly string[] };

export interface ParsedRef {
  readonly book: string;
  readonly chapter: number | null;
  readonly verseStart: number | null;
  readonly endChapter: number | null;
  readonly verseEnd: number | null;
  readonly canonical: string;
}

const RAW_BOOKS: ReadonlyArray<[string, string, string[], Testament, Section, number]> = [
  ["GEN", "Genesis", ["gen", "ge", "gn", "genesis"], "OT", "Torah", 50],
  ["EXO", "Exodus", ["exo", "ex", "exod", "exodus"], "OT", "Torah", 40],
  ["LEV", "Leviticus", ["lev", "le", "lv", "leviticus"], "OT", "Torah", 27],
  ["NUM", "Numbers", ["num", "nu", "nm", "numbers"], "OT", "Torah", 36],
  ["DEU", "Deuteronomy", ["deu", "dt", "deut", "deuteronomy"], "OT", "Torah", 34],
  ["JOS", "Joshua", ["jos", "josh", "joshua"], "OT", "History", 24],
  ["JDG", "Judges", ["jdg", "judg", "judges"], "OT", "History", 21],
  ["RUT", "Ruth", ["rut", "ru", "ruth"], "OT", "History", 4],
  ["1SA", "1 Samuel", ["1sa", "1sam", "1 sam", "1 samuel"], "OT", "History", 31],
  ["2SA", "2 Samuel", ["2sa", "2sam", "2 sam", "2 samuel"], "OT", "History", 24],
  ["1KI", "1 Kings", ["1ki", "1kgs", "1 kings"], "OT", "History", 22],
  ["2KI", "2 Kings", ["2ki", "2kgs", "2 kings"], "OT", "History", 25],
  ["1CH", "1 Chronicles", ["1ch", "1chr", "1 chronicles"], "OT", "History", 29],
  ["2CH", "2 Chronicles", ["2ch", "2chr", "2 chronicles"], "OT", "History", 36],
  ["EZR", "Ezra", ["ezr", "ezra"], "OT", "History", 10],
  ["NEH", "Nehemiah", ["neh", "nehemiah"], "OT", "History", 13],
  ["EST", "Esther", ["est", "esther"], "OT", "History", 10],
  ["JOB", "Job", ["job"], "OT", "Wisdom", 42],
  ["PSA", "Psalms", ["psa", "ps", "pss", "psalm", "psalms"], "OT", "Wisdom", 150],
  ["PRO", "Proverbs", ["pro", "pr", "prov", "proverbs"], "OT", "Wisdom", 31],
  ["ECC", "Ecclesiastes", ["ecc", "eccl", "ecclesiastes"], "OT", "Wisdom", 12],
  ["SNG", "Song of Solomon", ["sng", "song", "sos", "song of solomon"], "OT", "Wisdom", 8],
  ["ISA", "Isaiah", ["isa", "is", "isaiah"], "OT", "Prophets", 66],
  ["JER", "Jeremiah", ["jer", "je", "jeremiah"], "OT", "Prophets", 52],
  ["LAM", "Lamentations", ["lam", "lamentations"], "OT", "Prophets", 5],
  ["EZK", "Ezekiel", ["ezk", "ezek", "ezekiel"], "OT", "Prophets", 48],
  ["DAN", "Daniel", ["dan", "da", "daniel"], "OT", "Prophets", 12],
  ["HOS", "Hosea", ["hos", "hosea"], "OT", "Prophets", 14],
  ["JOL", "Joel", ["jol", "joel"], "OT", "Prophets", 3],
  ["AMO", "Amos", ["amo", "amos"], "OT", "Prophets", 9],
  ["OBA", "Obadiah", ["oba", "obad", "obadiah"], "OT", "Prophets", 1],
  ["JON", "Jonah", ["jon", "jonah"], "OT", "Prophets", 4],
  ["MIC", "Micah", ["mic", "micah"], "OT", "Prophets", 7],
  ["NAM", "Nahum", ["nam", "nah", "nahum"], "OT", "Prophets", 3],
  ["HAB", "Habakkuk", ["hab", "habakkuk"], "OT", "Prophets", 3],
  ["ZEP", "Zephaniah", ["zep", "zeph", "zephaniah"], "OT", "Prophets", 3],
  ["HAG", "Haggai", ["hag", "haggai"], "OT", "Prophets", 2],
  ["ZEC", "Zechariah", ["zec", "zech", "zechariah"], "OT", "Prophets", 14],
  ["MAL", "Malachi", ["mal", "malachi"], "OT", "Prophets", 4],
  ["MAT", "Matthew", ["mat", "mt", "matt", "matthew"], "NT", "Gospels", 28],
  ["MRK", "Mark", ["mrk", "mk", "mark"], "NT", "Gospels", 16],
  ["LUK", "Luke", ["luk", "lk", "luke"], "NT", "Gospels", 24],
  ["JHN", "John", ["jhn", "jn", "john"], "NT", "Gospels", 21],
  ["ACT", "Acts", ["act", "acts"], "NT", "Acts", 28],
  ["ROM", "Romans", ["rom", "ro", "rm", "romans"], "NT", "Epistles", 16],
  ["1CO", "1 Corinthians", ["1co", "1cor", "1 cor", "1 corinthians"], "NT", "Epistles", 16],
  ["2CO", "2 Corinthians", ["2co", "2cor", "2 cor", "2 corinthians"], "NT", "Epistles", 13],
  ["GAL", "Galatians", ["gal", "ga", "galatians"], "NT", "Epistles", 6],
  ["EPH", "Ephesians", ["eph", "ephesians"], "NT", "Epistles", 6],
  ["PHP", "Philippians", ["php", "phil", "philippians"], "NT", "Epistles", 4],
  ["COL", "Colossians", ["col", "colossians"], "NT", "Epistles", 4],
  ["1TH", "1 Thessalonians", ["1th", "1thess", "1 thessalonians"], "NT", "Epistles", 5],
  ["2TH", "2 Thessalonians", ["2th", "2thess", "2 thessalonians"], "NT", "Epistles", 3],
  ["1TI", "1 Timothy", ["1ti", "1tim", "1 timothy"], "NT", "Epistles", 6],
  ["2TI", "2 Timothy", ["2ti", "2tim", "2 timothy"], "NT", "Epistles", 4],
  ["TIT", "Titus", ["tit", "titus"], "NT", "Epistles", 3],
  ["PHM", "Philemon", ["phm", "phlm", "philemon"], "NT", "Epistles", 1],
  ["HEB", "Hebrews", ["heb", "hebrews"], "NT", "Epistles", 13],
  ["JAS", "James", ["jas", "jam", "james"], "NT", "Epistles", 5],
  ["1PE", "1 Peter", ["1pe", "1pet", "1 pet", "1 peter"], "NT", "Epistles", 5],
  ["2PE", "2 Peter", ["2pe", "2pet", "2 pet", "2 peter"], "NT", "Epistles", 3],
  ["1JN", "1 John", ["1jn", "1john", "1 john"], "NT", "Epistles", 5],
  ["2JN", "2 John", ["2jn", "2john", "2 john"], "NT", "Epistles", 1],
  ["3JN", "3 John", ["3jn", "3john", "3 john"], "NT", "Epistles", 1],
  ["JUD", "Jude", ["jud", "jude"], "NT", "Epistles", 1],
  ["REV", "Revelation", ["rev", "re", "revelation"], "NT", "Apocalyptic", 22],
  // Standard USFM 3.0 Deuterocanonical / Apocryphal books (Paratext eng.vrs)
  ["TOB", "Tobit", ["tob", "tobit"], "DC", "Deuterocanon", 14],
  ["JDT", "Judith", ["jdt", "jdth", "judith"], "DC", "Deuterocanon", 16],
  ["ESG", "Esther (Greek)", ["esg", "gkest", "greek esther", "addesth", "additions to esther"], "DC", "Deuterocanon", 10],
  ["WIS", "Wisdom of Solomon", ["wis", "wisd", "wisdom", "wisdom of solomon"], "DC", "Deuterocanon", 19],
  ["SIR", "Sirach", ["sir", "sirach", "ecclus", "ecclesiasticus", "ben sira"], "DC", "Deuterocanon", 51],
  ["BAR", "Baruch", ["bar", "baruch"], "DC", "Deuterocanon", 6],
  ["LJE", "Letter of Jeremiah", ["lje", "epjer", "letter of jeremiah", "epistle of jeremiah"], "DC", "Deuterocanon", 1],
  ["S3Y", "Song of the Three Young Men", ["s3y", "pr azar", "prayer of azariah", "song of the three", "song of the three young men"], "DC", "Deuterocanon", 1],
  ["SUS", "Susanna", ["sus", "susanna"], "DC", "Deuterocanon", 1],
  ["BEL", "Bel and the Dragon", ["bel", "bel and the dragon"], "DC", "Deuterocanon", 1],
  ["1MA", "1 Maccabees", ["1ma", "1macc", "1 macc", "1 maccabees"], "DC", "Deuterocanon", 16],
  ["2MA", "2 Maccabees", ["2ma", "2macc", "2 macc", "2 maccabees"], "DC", "Deuterocanon", 15],
  ["1ES", "1 Esdras", ["1es", "1esd", "1 esd", "1 esdras"], "DC", "Deuterocanon", 9],
  ["MAN", "Prayer of Manasseh", ["man", "prman", "pr man", "prayer of manasseh"], "DC", "Deuterocanon", 1],
  ["PS2", "Psalm 151", ["ps2", "addps", "psalm 151"], "DC", "Deuterocanon", 1],
  ["3MA", "3 Maccabees", ["3ma", "3macc", "3 macc", "3 maccabees"], "DC", "Deuterocanon", 7],
  ["2ES", "2 Esdras", ["2es", "2esd", "2 esd", "2 esdras", "4 ezra"], "DC", "Deuterocanon", 16],
  ["4MA", "4 Maccabees", ["4ma", "4macc", "4 macc", "4 maccabees"], "DC", "Deuterocanon", 18],
  ["DAG", "Daniel (Greek)", ["dag", "gkdan", "greek daniel"], "DC", "Deuterocanon", 14],
];

export const BOOKS: readonly BookMeta[] = RAW_BOOKS.map(
  ([code, name, aliases, testament, section, chapters], idx) => ({
    code,
    name,
    aliases,
    testament,
    section,
    chapters,
    order: idx,
  }),
);

export const PROTESTANT_BOOKS: readonly BookMeta[] = BOOKS.filter((b) => b.testament !== "DC");
export const CATHOLIC_DC_CODES: ReadonlySet<string> = new Set([
  "TOB",
  "JDT",
  "WIS",
  "SIR",
  "BAR",
  "1MA",
  "2MA",
]);

export const BOOK_BY_CODE: ReadonlyMap<string, BookMeta> = new Map(BOOKS.map((b) => [b.code, b]));

const ALIAS_TO_CODE = new Map<string, string>();
for (const b of BOOKS) {
  ALIAS_TO_CODE.set(b.code.toLowerCase(), b.code);
  ALIAS_TO_CODE.set(b.name.toLowerCase(), b.code);
  for (const a of b.aliases) {
    ALIAS_TO_CODE.set(a.toLowerCase(), b.code);
    ALIAS_TO_CODE.set(a.replace(/\s+/g, "").toLowerCase(), b.code);
  }
}

export function resolveBookCode(input: string): string | null {
  const cleaned = input.trim().toLowerCase().replace(/\.$/, "");
  return ALIAS_TO_CODE.get(cleaned) ?? ALIAS_TO_CODE.get(cleaned.replace(/\s+/g, "")) ?? null;
}

const REF_CACHE_MAX = 512;
const parseRefCache = new Map<string, ParsedRef | null>();
const expandRefCache = new Map<string, readonly string[]>();

/**
 * Tolerant grab-bcv-style parser supporting:
 * - Single & same-chapter ranges: `ROM.8.1-4`, `Rom 8:1-4`, `rom8:15`, `ps 51 1`
 * - Cross-chapter pericopes: `ISA.52.13-53.12`, `Isa 52:13-53:12`, `GEN.1.1-2.3`, `ROM.7.24-8.4`
 * - Chapter ranges & books: `ROM.5-8`, `PSA.51`, `ROM`
 */
export function parseRef(raw: string): ParsedRef | null {
  const s = raw.trim();
  if (!s) return null;
  const hit = parseRefCache.get(s);
  if (hit !== undefined) return hit;

  const res = parseRefUncached(s);
  if (parseRefCache.size >= REF_CACHE_MAX) parseRefCache.clear();
  parseRefCache.set(s, res);
  return res;
}

function parseRefUncached(s: string): ParsedRef | null {

  const build = (
    code: string,
    chapter: number | null,
    verseStart: number | null,
    endChapter: number | null,
    verseEnd: number | null,
  ): ParsedRef | null => {
    const book = BOOK_BY_CODE.get(code);
    if (!book) return null;
    if (chapter !== null && (chapter < 1 || chapter > book.chapters)) return null;
    const ec = endChapter ?? chapter;
    if (ec !== null && (ec < 1 || ec > book.chapters)) return null;
    if (chapter !== null && ec !== null && ec < chapter) return null;
    if (verseStart !== null && verseStart < 1) return null;
    if (verseEnd !== null && verseEnd < 1) return null;
    if (chapter !== null && ec === chapter && verseStart !== null && verseEnd !== null && verseEnd < verseStart) {
      return null;
    }

    // Validate verse upper bounds against canonical 1,189-chapter v11n: eng table (corpus-free!)
    if (chapter !== null && verseStart !== null) {
      const maxStart = engMaxVerse(code, chapter);
      if (maxStart === null || verseStart > maxStart) return null;
    }
    if (ec !== null && verseEnd !== null) {
      const maxEnd = engMaxVerse(code, ec);
      if (maxEnd === null || verseEnd > maxEnd) return null;
    }

    let canonical: string;
    if (chapter === null) {
      canonical = code;
    } else if (verseStart === null) {
      canonical = ec !== null && ec !== chapter ? `${code}.${chapter}-${ec}` : `${code}.${chapter}`;
    } else if (ec !== null && ec !== chapter && verseEnd !== null) {
      canonical = `${code}.${chapter}.${verseStart}-${ec}.${verseEnd}`;
    } else if (verseEnd !== null && verseEnd !== verseStart) {
      canonical = `${code}.${chapter}.${verseStart}-${verseEnd}`;
    } else {
      canonical = `${code}.${chapter}.${verseStart}`;
    }
    return { book: code, chapter, verseStart, endChapter: ec, verseEnd: verseEnd ?? verseStart, canonical };
  };

  // 0. Exact bare book name (handles "Psalm 151", "S3Y", "PS2", "Wisdom of Solomon", etc.)
  const bareEarly = resolveBookCode(s);
  if (bareEarly) return build(bareEarly, null, null, null, null);

  // 0b. Repeated same-book OSIS/human range: "JHN.3.16-JHN.4.2", "JON.3-JON.4", "1CO.12.31-1CO.13.4", "JHN.3.16-JHN.3.18"
  const repBookM =
    /^([1-4]?\s*[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z]+){0,5})[.\s]+(\d+(?:[:.]\d+)?)\s*[-–—]\s*([1-4]?\s*[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z]+){0,5})[.\s]+(\d+(?:[:.]\d+)?)$/.exec(
      s,
    );
  if (repBookM) {
    const startCode = resolveBookCode(repBookM[1]);
    const endCode = resolveBookCode(repBookM[3]);
    if (!startCode || startCode !== endCode) return null;
    const lhs = repBookM[2].split(/[:.]/).map(Number);
    const rhs = repBookM[4].split(/[:.]/).map(Number);
    if (lhs.length === 2 && rhs.length === 2) {
      return build(startCode, lhs[0], lhs[1], rhs[0], rhs[1]);
    }
    if (lhs.length === 1 && rhs.length === 1) {
      return build(startCode, lhs[0], null, rhs[0], null);
    }
    return null;
  }

  // 1. Cross-chapter canonical or human form: "ISA.52.13-53.12", "Isa 52:13-53:12", "1 Maccabees 1:1-2:10"
  const crossM =
    /^([1-4]?\s*[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z]+){0,5})[.\s]+(\d+)[:.](\d+)\s*[-–—]\s*(\d+)[:.](\d+)$/.exec(s);
  if (crossM) {
    const code = resolveBookCode(crossM[1]);
    if (code) return build(code, Number(crossM[2]), Number(crossM[3]), Number(crossM[4]), Number(crossM[5]));
  }

  // 2. Canonical or human chapter range: "ROM.5-8", "Rom 5-8", "Genesis 4-7", "1MA.1-2"
  const chapRangeM = /^([1-4]?\s*[A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z]+){0,5})[.\s]+(\d+)\s*[-–—]\s*(\d+)$/.exec(s);
  if (chapRangeM) {
    const code = resolveBookCode(chapRangeM[1]);
    if (code) return build(code, Number(chapRangeM[2]), null, Number(chapRangeM[3]), null);
  }

  // 3. Canonical dot form: BOOK(.CH(.V(-V2)?)?)? (supports S3Y.1.29, PS2.1.1, 4MA.1.1)
  const dotM = /^([1-4]?[A-Za-z][A-Za-z0-9]*)(?:\.(\d+)(?:\.(\d+)(?:-(\d+))?)?)?$/.exec(s);
  if (dotM) {
    const code = resolveBookCode(dotM[1]);
    if (code) {
      const ch = dotM[2] ? Number(dotM[2]) : null;
      const vs = dotM[3] ? Number(dotM[3]) : null;
      const ve = dotM[4] ? Number(dotM[4]) : vs;
      return build(code, ch, vs, ch, ve);
    }
  }

  // 4. Compact or spaced grab-bcv form: "rom8", "rom8:15", "jn3 16", "ps 51:1-4", "1 cor 13 4", "s3y 1:29"
  const flexM =
    /^([1-4]?\s*[A-Za-z]+(?:\s+[A-Za-z]+){0,5}|S3Y|PS2)\s*(\d+)(?:(?:\s*[:.\s]\s*)(\d+)(?:\s*[-–—]\s*(\d+))?)?$/i.exec(
      s,
    );
  if (flexM) {
    const code = resolveBookCode(flexM[1]);
    if (code) {
      const ch = Number(flexM[2]);
      const vs = flexM[3] ? Number(flexM[3]) : null;
      const ve = flexM[4] ? Number(flexM[4]) : vs;
      return build(code, ch, vs, ch, ve);
    }
  }

  // 5. Bare book name
  const bare = resolveBookCode(s);
  if (bare) return build(bare, null, null, null, null);
  return null;
}

export function expandRefToVerses(
  ref: string,
  chapterVerseCount?: (book: string, chapter: number) => number,
): readonly string[] {
  if (!chapterVerseCount) {
    const cached = expandRefCache.get(ref);
    if (cached !== undefined) return cached;
  }
  const p = parseRef(ref);
  if (!p) return [];

  const finish = (out: readonly string[]) => {
    if (!chapterVerseCount) {
      if (expandRefCache.size >= REF_CACHE_MAX) expandRefCache.clear();
      expandRefCache.set(ref, out);
    }
    return out;
  };

  const maxVerse = (book: string, ch: number): number => {
    if (chapterVerseCount) return chapterVerseCount(book, ch);
    return engMaxVerse(book, ch) ?? 176;
  };

  if (p.chapter !== null && p.verseStart !== null) {
    const endCh = p.endChapter ?? p.chapter;
    const endV = p.verseEnd ?? p.verseStart;
    if (endCh === p.chapter) {
      const out: string[] = [];
      for (let v = p.verseStart; v <= endV; v++) out.push(`${p.book}.${p.chapter}.${v}`);
      return finish(out);
    }
    const out: string[] = [];
    for (let ch = p.chapter; ch <= endCh; ch++) {
      const lo = ch === p.chapter ? p.verseStart : 1;
      const hi = ch === endCh ? endV : maxVerse(p.book, ch);
      for (let v = lo; v <= hi; v++) out.push(`${p.book}.${ch}.${v}`);
    }
    return finish(out);
  }

  if (p.chapter !== null) {
    const endCh = p.endChapter ?? p.chapter;
    const out: string[] = [];
    for (let ch = p.chapter; ch <= endCh; ch++) {
      const hi = maxVerse(p.book, ch);
      for (let v = 1; v <= hi; v++) out.push(`${p.book}.${ch}.${v}`);
    }
    return finish(out);
  }

  const book = BOOK_BY_CODE.get(p.book);
  if (!book) return [];
  const out: string[] = [];
  for (let ch = 1; ch <= book.chapters; ch++) {
    const hi = maxVerse(p.book, ch);
    for (let v = 1; v <= hi; v++) out.push(`${p.book}.${ch}.${v}`);
  }
  return finish(out);
}

const SECTION_ALIAS_SET = new Set([
  "torah",
  "pentateuch",
  "law",
  "history",
  "wisdom",
  "poetry",
  "poetic",
  "prophets",
  "major prophets",
  "minor prophets",
  "gospels",
  "acts",
  "epistles",
  "pauline epistles",
  "pauline",
  "general epistles",
  "catholic epistles",
  "apocalyptic",
  "deuterocanon",
  "apocrypha",
]);

const MAJOR_PROPHETS = new Set(["ISA", "JER", "LAM", "EZK", "DAN"]);
const PAULINE_EPISTLES = new Set([
  "ROM",
  "1CO",
  "2CO",
  "GAL",
  "EPH",
  "PHP",
  "COL",
  "1TH",
  "2TH",
  "1TI",
  "2TI",
  "TIT",
  "PHM",
]);

export function isValidSectionName(s: string): boolean {
  const t = s.trim().toLowerCase();
  return t.length > 0 && SECTION_ALIAS_SET.has(t);
}

export function bookSections(book: BookMeta): readonly string[] {
  const out: string[] = [book.section];
  if (book.section === "Torah") {
    out.push("Pentateuch", "Law");
  } else if (book.section === "Wisdom") {
    out.push("Poetry", "Poetic");
  } else if (book.section === "Prophets") {
    out.push(MAJOR_PROPHETS.has(book.code) ? "Major Prophets" : "Minor Prophets");
  } else if (book.section === "Epistles") {
    if (PAULINE_EPISTLES.has(book.code)) {
      out.push("Pauline Epistles", "Pauline");
    } else {
      out.push("General Epistles", "Catholic Epistles");
    }
  } else if (book.section === "Deuterocanon") {
    out.push("Apocrypha");
  }
  return out;
}

export function bookMatchesSection(book: BookMeta, section: string): boolean {
  const low = section.trim().toLowerCase();
  if (!low) return false;
  return bookSections(book).some((sec) => sec.toLowerCase() === low);
}

export function refInScope(ref: string, scope: string): boolean {
  const parsed = parseRef(ref);
  if (!parsed) return false;
  const book = BOOK_BY_CODE.get(parsed.book);
  if (!book) return false;

  const s = scope.trim();
  const upper = s.toUpperCase();
  if (upper === "OT" || upper === "NT" || upper === "DC") return book.testament === upper;
  if (bookMatchesSection(book, s)) return true;

  const target = parseRef(s);
  if (!target) return false;
  if (parsed.book !== target.book) return false;
  if (target.chapter === null) return true;
  if (parsed.chapter === null) return false;

  const pStartCh = parsed.chapter;
  const pEndCh = parsed.endChapter ?? pStartCh;
  const tStartCh = target.chapter;
  const tEndCh = target.endChapter ?? tStartCh;

  if (pEndCh < tStartCh || pStartCh > tEndCh) return false;
  if (target.verseStart === null) return true;
  if (parsed.verseStart === null) return true;

  const pStartPos = pStartCh * 1000 + parsed.verseStart;
  const pEndPos = pEndCh * 1000 + (parsed.verseEnd ?? parsed.verseStart);
  const tStartPos = tStartCh * 1000 + target.verseStart;
  const tEndPos = tEndCh * 1000 + (target.verseEnd ?? target.verseStart);
  return pStartPos <= tEndPos && pEndPos >= tStartPos;
}

export function humanRefLabel(ref: string): string {
  const p = parseRef(ref);
  if (!p) return ref;
  const name = BOOK_BY_CODE.get(p.book)?.name ?? p.book;
  if (p.chapter === null) return name;
  const ec = p.endChapter ?? p.chapter;
  if (p.verseStart === null) {
    return ec !== p.chapter ? `${name} ${p.chapter}–${ec}` : `${name} ${p.chapter}`;
  }
  if (ec !== p.chapter && p.verseEnd !== null) {
    return `${name} ${p.chapter}:${p.verseStart}–${ec}:${p.verseEnd}`;
  }
  if (p.verseEnd && p.verseEnd !== p.verseStart) {
    return `${name} ${p.chapter}:${p.verseStart}–${p.verseEnd}`;
  }
  return `${name} ${p.chapter}:${p.verseStart}`;
}

export function buildVerseRange(
  anchorRef: string,
  focusRef: string,
): { readonly canonical: string; readonly verses: readonly string[] } {
  const a = parseRef(anchorRef);
  const b = parseRef(focusRef);
  if (!a || !b || a.book !== b.book || a.chapter === null || b.chapter === null || a.verseStart === null || b.verseStart === null) {
    return { canonical: anchorRef, verses: [anchorRef] };
  }
  const aPos = a.chapter * 1000 + a.verseStart;
  const bPos = b.chapter * 1000 + b.verseStart;
  const start = aPos <= bPos ? a : b;
  const end = aPos <= bPos ? b : a;
  const canonical =
    start.chapter === end.chapter
      ? start.verseStart === end.verseStart
        ? `${start.book}.${start.chapter}.${start.verseStart}`
        : `${start.book}.${start.chapter}.${start.verseStart}-${end.verseStart}`
      : `${start.book}.${start.chapter}.${start.verseStart}-${end.chapter}.${end.verseStart}`;
  return { canonical, verses: expandRefToVerses(canonical) };
}

export function displayVerseNumber(
  verse: VerseEntry,
  viewV11n: Versification,
): { readonly label: string; readonly shifted: boolean; readonly note?: string } {
  if (viewV11n === "org" && verse.book === "PSA" && verse.chapter === 51) {
    return {
      label: `${verse.verse + 2}`,
      shifted: true,
      note: `Hebrew (org) v.${verse.verse + 2} = English (eng) v.${verse.verse} (superscription = vv. 1–2)`,
    };
  }
  if (viewV11n === "lxx" && verse.book === "PSA" && verse.chapter === 51) {
    return {
      label: `${verse.verse + 2}`,
      shifted: true,
      note: `LXX Ps 50:${verse.verse + 2} = English Ps 51:${verse.verse}`,
    };
  }
  return { label: `${verse.verse}`, shifted: false };
}

export function chapterDisplayTitle(chapterRef: string, viewV11n: Versification): string {
  const [book, ch] = chapterRef.split(".");
  const meta = BOOK_BY_CODE.get(book);
  if (!meta) return chapterRef;
  if (viewV11n === "lxx" && book === "PSA" && ch === "51") return "Psalms 50 (LXX) / 51 (eng)";
  if (viewV11n === "org" && book === "PSA" && ch === "51") return "Psalms 51 (Hebrew org, +2 verse offset)";
  return `${meta.name} ${ch}`;
}

export function readerHrefForRef(ref: string): string {
  const parsed = parseRef(ref.replace(/^@/, ""));
  const canon = parsed?.canonical ?? ref.replace(/^@/, "");
  return `/?ref=${encodeURIComponent(canon)}`;
}

export type AtRefSegment =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "at-ref"; readonly text: string; readonly canonical: string };

/** Shared `@Ref` source pattern (reused by both inline `@Ref` linkifying and `.leaf` syntax highlighting). */
export const AT_REF_PATTERN =
  "@[1-4]?\\s*[A-Za-z]+(?:\\s+(?:of|and|the)\\s+[A-Za-z]+)*\\s+\\d+(?::\\d+(?:-\\d+(?::\\d+)?)?|-\\d+)?|@(?:[1-4]?[A-Za-z]+|S3Y|PS2)(?:\\.\\d+(?:\\.\\d+(?:-\\d+(?:\\.\\d+)?)?|-\\d+)?)?";

const AT_REF_RE = new RegExp(`(?:${AT_REF_PATTERN})`, "g");

export function splitTextWithAtRefs(text: string): readonly AtRefSegment[] {
  if (!text.includes("@")) return [{ kind: "text", text }];
  const out: AtRefSegment[] = [];
  let last = 0;

  for (const m of text.matchAll(AT_REF_RE)) {
    const start = m.index ?? 0;
    // Skip email addresses and mid-identifier `@`
    if (start > 0 && /[A-Za-z0-9._%+-]/.test(text[start - 1])) continue;

    const rawRef = m[0].slice(1);
    const parsed = parseRef(rawRef);
    if (!parsed) continue;
    // Avoid false positives on lowercase prose like `@is` or `@am`; allow bare book refs only when uppercase USFM (e.g. `@ROM`, `@1CO`, `@S3Y`, `@PS2`)
    if (parsed.chapter === null && !/^(?:[1-4]?[A-Z]{2,3}|S3Y|PS2)$/.test(rawRef)) continue;

    if (start > last) out.push({ kind: "text", text: text.slice(last, start) });
    out.push({ kind: "at-ref", text: m[0], canonical: parsed.canonical });
    last = start + m[0].length;
  }

  if (last === 0) return [{ kind: "text", text }];
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

const AMBIGUOUS_LOWERCASE_BOOK_WORDS = new Set([
  "is",
  "re",
  "ex",
  "so",
  "am",
  "in",
  "no",
  "ge",
  "le",
  "pr",
  "da",
]);

// High-confidence bare Scripture mentions in prose:
// 1. Human `Book Ch:V` (with optional range or cross-chapter range), e.g. `1 Corinthians 7:9`, `1 Cor. 7:9`, `Isa 52:13–53:12`
// 2. Canonical dot-notation, e.g. `1CO.7.9`, `ROM.8.1-4`, `PSA.51`
const PROSE_REF_RE =
  /(?<![A-Za-z0-9_])(?:([1-4]?\s*[A-Za-z]{2,}(?:\s+(?:of|and|the)\s+[A-Za-z]+)*)\.?\s+(\d{1,3}:\d{1,3}(?:\s*[-–—]\s*\d{1,3}(?::\d{1,3})?)?)|((?:[1-4]?[A-Z]{2,3}|S3Y|PS2)\.\d{1,3}(?:\.\d{1,3}(?:-\d{1,3}(?:\.\d{1,3})?)?|-\d{1,3})?))(?![A-Za-z0-9_])/g;

/**
 * Extracts high-confidence bare Scripture references written in plain note prose
 * (e.g. `Makes me think of 1 Corinthians 7:9` -> `["1CO.7.9"]`), ignoring
 * already-linked `[[REF]]` tokens. Non-normative UI/recommender helper.
 */
export function extractProseRefs(text: string): readonly string[] {
  if (!text) return [];
  // Blank out formal `[[...]]` inline links so we only surface unlinked prose mentions
  const cleaned = text.replace(/\[\[[^\]]+\]\]/g, (m) => " ".repeat(m.length));
  const out: string[] = [];
  const seen = new Set<string>();

  for (const m of cleaned.matchAll(PROSE_REF_RE)) {
    let parsed: ParsedRef | null = null;
    if (m[1] && m[2]) {
      const rawBook = m[1].trim();
      const rawNums = m[2].replace(/\s+/g, "");
      if (
        rawBook.length === 2 &&
        rawBook === rawBook.toLowerCase() &&
        AMBIGUOUS_LOWERCASE_BOOK_WORDS.has(rawBook)
      ) {
        continue;
      }
      parsed = parseRef(`${rawBook} ${rawNums}`);
      if (!parsed && /^[1-3]\s+/.test(rawBook)) {
        const strippedBook = rawBook.replace(/^[1-3]\s+/, "");
        if (
          !(
            strippedBook.length === 2 &&
            strippedBook === strippedBook.toLowerCase() &&
            AMBIGUOUS_LOWERCASE_BOOK_WORDS.has(strippedBook)
          )
        ) {
          parsed = parseRef(`${strippedBook} ${rawNums}`);
        }
      }
    } else if (m[3]) {
      parsed = parseRef(m[3]);
    }
    if (!parsed) continue;
    if (!seen.has(parsed.canonical)) {
      seen.add(parsed.canonical);
      out.push(parsed.canonical);
    }
  }
  return out;
}
