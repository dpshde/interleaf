#!/usr/bin/env node
/**
 * Builds the full 66-book (1,189-chapter, 31,086-verse) BSB + KJV corpus (`src/data/corpus.json`)
 * from local route.bible datasets while preserving existing Strong's annotations, lexicon,
 * and handcrafted chapter layouts for the core study chapters.
 *
 * Compact schema (`v: 2`) keeps `src/data/corpus.json` lean in git while allowing
 * `scripts/sync-agentic.mjs` to emit:
 *   - `src/data/corpus-seed.json` (Romans 8 BSB only, ~9 KB for instant first paint)
 *   - `public/data/bsb/{BOOK}.json` (66 tiny per-book shards for <30ms navigation)
 *   - `public/data/kjv/{BOOK}.json` (66 tiny per-book KJV shards)
 *   - `public/data/corpus-bsb.json` & `public/data/corpus-kjv.json` (full-Bible search)
 *
 * Usage:
 *   node scripts/sync-full-bible.mjs
 *   ROUTE_BIBLE_DIR=/path/to/route-bible node scripts/sync-full-bible.mjs
 */

import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const RB = process.env.ROUTE_BIBLE_DIR || path.resolve(ROOT, "../route-bible");
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");

const BSB_PATH = path.join(RB, "dist/bsb.jsonl");
const KJV_PATH = path.join(RB, "kjv.jsonl");
const OVERVIEW_DIR = path.join(RB, "vendor/overview");

if (!fs.existsSync(BSB_PATH) || !fs.existsSync(KJV_PATH)) {
  console.error(`route.bible datasets not found at ${RB}. Set ROUTE_BIBLE_DIR to override.`);
  process.exit(1);
}

const OSIS_TO_USFM = {
  Gen: "GEN", Exod: "EXO", Lev: "LEV", Num: "NUM", Deut: "DEU",
  Josh: "JOS", Judg: "JDG", Ruth: "RUT", "1Sam": "1SA", "2Sam": "2SA",
  "1Kgs": "1KI", "2Kgs": "2KI", "1Chr": "1CH", "2Chr": "2CH",
  Ezra: "EZR", Neh: "NEH", Esth: "EST", Job: "JOB", Ps: "PSA",
  Prov: "PRO", Eccl: "ECC", Song: "SNG", Isa: "ISA", Jer: "JER",
  Lam: "LAM", Ezek: "EZK", Dan: "DAN", Hos: "HOS", Joel: "JOL",
  Amos: "AMO", Obad: "OBA", Jonah: "JON", Mic: "MIC", Nah: "NAM",
  Hab: "HAB", Zeph: "ZEP", Hag: "HAG", Zech: "ZEC", Mal: "MAL",
  Matt: "MAT", Mark: "MRK", Luke: "LUK", John: "JHN", Acts: "ACT",
  Rom: "ROM", "1Cor": "1CO", "2Cor": "2CO", Gal: "GAL", Eph: "EPH",
  Phil: "PHP", Col: "COL", "1Thess": "1TH", "2Thess": "2TH",
  "1Tim": "1TI", "2Tim": "2TI", Titus: "TIT", Phlm: "PHM", Heb: "HEB",
  Jas: "JAS", "1Pet": "1PE", "2Pet": "2PE", "1John": "1JN", "2John": "2JN",
  "3John": "3JN", Jude: "JUD", Rev: "REV",
};

const BOOK_ORDER = [
  "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA",
  "1KI", "2KI", "1CH", "2CH", "EZR", "NEH", "EST", "JOB", "PSA", "PRO",
  "ECC", "SNG", "ISA", "JER", "LAM", "EZK", "DAN", "HOS", "JOL", "AMO",
  "OBA", "JON", "MIC", "NAM", "HAB", "ZEP", "HAG", "ZEC", "MAL",
  "MAT", "MRK", "LUK", "JHN", "ACT", "ROM", "1CO", "2CO", "GAL", "EPH",
  "PHP", "COL", "1TH", "2TH", "1TI", "2TI", "TIT", "PHM", "HEB", "JAS",
  "1PE", "2PE", "1JN", "2JN", "3JN", "JUD", "REV",
];
const BOOK_RANK = new Map(BOOK_ORDER.map((b, i) => [b, i]));

const KJV_FALLBACKS = {
  "MAT.12.50":
    "For whosoever shall do the will of my Father which is in heaven, the same is my brother, and sister, and mother.",
};

// Preserve existing Strong's lexicon, verse-level Strong's codes, entities, and handcrafted layouts
const existing = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
const existingStrongs = new Map();
const existingEntities = new Map();
if (Array.isArray(existing.verses)) {
  for (const v of existing.verses) {
    if (Array.isArray(v)) {
      const [ref, , , ents, strs] = v;
      if (strs?.length) existingStrongs.set(ref, strs);
      if (ents?.length) existingEntities.set(ref, ents);
    } else if (v && typeof v === "object") {
      if (v.strongs?.length) existingStrongs.set(v.ref, v.strongs);
      if (v.entities?.length) existingEntities.set(v.ref, v.entities);
    }
  }
}

const kjvByRef = new Map();
for (const line of fs.readFileSync(KJV_PATH, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const r = JSON.parse(line);
  const [ob, ch, v] = r.ref.split(".");
  const usfm = OSIS_TO_USFM[ob];
  if (!usfm) continue;
  kjvByRef.set(`${usfm}.${ch}.${v}`, r.text);
}

const parsedVerses = [];
const chaptersSeen = new Set();
for (const line of fs.readFileSync(BSB_PATH, "utf8").split("\n")) {
  if (!line.trim()) continue;
  const r = JSON.parse(line);
  const [ob, chStr, vStr] = r.ref.split(".");
  const usfm = OSIS_TO_USFM[ob];
  if (!usfm) continue;
  const ch = Number(chStr);
  const v = Number(vStr);
  const ref = `${usfm}.${ch}.${v}`;
  const bsbText = r.text;
  const kjvText = kjvByRef.get(ref) ?? KJV_FALLBACKS[ref] ?? bsbText;
  const ents = existingEntities.get(ref) ?? (Array.isArray(r.entities) ? r.entities : []);
  const strs = existingStrongs.get(ref) ?? [];
  chaptersSeen.add(`${usfm}.${ch}`);
  parsedVerses.push({
    book: usfm,
    chapter: ch,
    verse: v,
    ref,
    bsb: bsbText,
    kjv: kjvText,
    entities: ents,
    strongs: strs,
  });
}

parsedVerses.sort(
  (a, b) =>
    (BOOK_RANK.get(a.book) ?? 999) - (BOOK_RANK.get(b.book) ?? 999) ||
    a.chapter - b.chapter ||
    a.verse - b.verse,
);

// Compact tuple format: [ref, bsb, kjv, entities?, strongs?]
const compactVerses = parsedVerses.map((v) => {
  const row = [v.ref, v.bsb, v.kjv];
  const hasEnts = v.entities.length > 0;
  const hasStrs = v.strongs.length > 0;
  if (hasEnts || hasStrs) row.push(hasEnts ? v.entities : []);
  if (hasStrs) row.push(v.strongs);
  return row;
});

// Preserve handcrafted chapterLayout for the existing core chapters, and extract
// compact pericope headings [[startVerse, title], ...] for all remaining chapters.
const chapterLayout = existing.chapterLayout ?? {};
const chapterHeadings = {};

for (const chapKey of chaptersSeen) {
  if (chapterLayout[chapKey]) continue;
  const [book, chStr] = chapKey.split(".");
  const ovPath = path.join(OVERVIEW_DIR, book, `${chStr}.json`);
  if (!fs.existsSync(ovPath)) continue;
  try {
    const ov = JSON.parse(fs.readFileSync(ovPath, "utf8"));
    const secs = ov?.chapter?.sections;
    if (!Array.isArray(secs) || secs.length === 0) continue;
    const headings = [];
    for (const s of secs) {
      if (!s?.title || !s?.range) continue;
      const m = String(s.range).match(/^(\d+)/);
      if (!m) continue;
      headings.push([Number(m[1]), String(s.title).trim()]);
    }
    if (headings.length > 0) chapterHeadings[chapKey] = headings;
  } catch {
    // Skip malformed overview file
  }
}

const out = {
  formatVersion: 2,
  strongsLexicon: existing.strongsLexicon,
  chapterLayout,
  chapterHeadings,
  verses: compactVerses,
};

fs.writeFileSync(CORPUS_PATH, JSON.stringify(out));
const mb = (fs.statSync(CORPUS_PATH).size / 1e6).toFixed(2);
console.log(
  `Wrote ${CORPUS_PATH} (${mb} MB): ${compactVerses.length} verses across ${chaptersSeen.size} chapters (${Object.keys(chapterLayout).length} curated layouts + ${Object.keys(chapterHeadings).length} pericope heading maps).`,
);
