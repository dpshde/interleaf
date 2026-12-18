#!/usr/bin/env node
/**
 * Compiles a compact, browser-ready syntax suggestion index (`src/data/route-bible-suggestions.json`)
 * from local route.bible datasets:
 * - OpenBible/TSK voted cross-references (`.tmp/openbible/cross_references.txt`)
 * - Chapter overviews: pericope sections & curated cross-refs (`vendor/overview/{BOOK}/{CH}.json`)
 * - Chapter key verses & OT<->NT complements (`ios/RouteBible/Resources/Data/chapter-*.json`)
 * - Curated Bible study topics (`vendor/openbible/topic-scores.txt` + `.tmp/origin-gold/topic-curation.json` + `vendor/proofs/`)
 * - Biblical people, places & groups (`ios/RouteBible/Resources/Data/route-bible.sqlite` `entities` table)
 * - Reading plans (`ios/RouteBible/Resources/Data/reading-plans.json`)
 *
 * Usage:
 *   node scripts/sync-route-bible-suggestions.mjs
 *   ROUTE_BIBLE_DIR=/path/to/route-bible node scripts/sync-route-bible-suggestions.mjs
 */

import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const RB = process.env.ROUTE_BIBLE_DIR || path.resolve(ROOT, "../route-bible");
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const OUT_PATH = path.join(ROOT, "src/data/route-bible-suggestions.json");

if (!fs.existsSync(RB)) {
  console.error(`route.bible repo not found at ${RB}. Set ROUTE_BIBLE_DIR to override.`);
  process.exit(1);
}

const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
const parsedVerses = corpus.verses.map((v) => {
  if (Array.isArray(v)) {
    const ref = String(v[0] || "");
    const parts = ref.split(".");
    return { ref, book: parts[0], chapter: Number(parts[1]), entities: v[3] || [] };
  }
  return { ref: v.ref, book: v.book, chapter: v.chapter, entities: v.entities || [] };
});
const allCorpusChapters = [...new Set(parsedVerses.map((v) => `${v.book}.${v.chapter}`))];

// Curated showcase chapters for dense verse-level xrefs, sections & verseTopics (keeps bundle compact)
const DETAIL_CHAPTER_SET = new Set([
  "GEN.1", "GEN.2", "GEN.3",
  "PSA.23", "PSA.50", "PSA.51", "PSA.52",
  "ISA.52", "ISA.53", "ISA.54",
  "JHN.1", "JHN.2", "JHN.3",
  "ROM.1", "ROM.2", "ROM.3", "ROM.4", "ROM.5", "ROM.6", "ROM.7", "ROM.8",
  "ROM.9", "ROM.10", "ROM.11", "ROM.12", "ROM.13", "ROM.14", "ROM.15", "ROM.16",
  "GAL.4", "GAL.5",
  "EPH.2",
  "HEB.11",
  "REV.12",
]);
const loadedChapters = allCorpusChapters.filter((ch) => DETAIL_CHAPTER_SET.has(ch));
const loadedChapterSet = new Set(loadedChapters);
const loadedVerseSet = new Set(
  parsedVerses.filter((v) => DETAIL_CHAPTER_SET.has(`${v.book}.${v.chapter}`)).map((v) => v.ref),
);
const corpusEntityNames = new Set(
  parsedVerses
    .filter((v) => DETAIL_CHAPTER_SET.has(`${v.book}.${v.chapter}`))
    .flatMap((v) => v.entities || [])
    .map((e) => e.toLowerCase()),
);

const OT_BOOKS = new Set([
  "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA", "1KI", "2KI",
  "1CH", "2CH", "EZR", "NEH", "EST", "JOB", "PSA", "PRO", "ECC", "SNG", "ISA", "JER",
  "LAM", "EZK", "DAN", "HOS", "JOL", "AMO", "OBA", "JON", "MIC", "NAM", "HAB", "ZEP",
  "HAG", "ZEC", "MAL",
]);
const isOT = (book) => OT_BOOKS.has(book);

// Extra key anchor verses frequently used in study presets / chains even outside loaded slice
const EXTRA_ANCHOR_VERSES = new Set([
  "JHN.3.16",
  "JHN.3.18",
  "EPH.2.8",
  "ROM.5.16",
  "GAL.4.4",
  "GAL.4.6",
  "REV.12.9",
  "ISA.52.13",
  "HEB.11.1",
]);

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
  Jas: "JAS", "1Pet": "1PE", "2Pet": "2PE", "1John": "1JN",
  "2John": "2JN", "3John": "3JN", Jude: "JUD", Rev: "REV",
};

const NAME_TO_USFM = {
  genesis: "GEN", exodus: "EXO", leviticus: "LEV", numbers: "NUM", deuteronomy: "DEU",
  joshua: "JOS", judges: "JDG", ruth: "RUT", "1 samuel": "1SA", "2 samuel": "2SA",
  "1 kings": "1KI", "2 kings": "2KI", "1 chronicles": "1CH", "2 chronicles": "2CH",
  ezra: "EZR", nehemiah: "NEH", esther: "EST", job: "JOB", psalm: "PSA", psalms: "PSA",
  proverbs: "PRO", ecclesiastes: "ECC", "song of solomon": "SNG", "song of songs": "SNG",
  isaiah: "ISA", jeremiah: "JER", lamentations: "LAM", ezekiel: "EZK", daniel: "DAN",
  hosea: "HOS", joel: "JOL", amos: "AMO", obadiah: "OBA", jonah: "JON", micah: "MIC",
  nahum: "NAM", habakkuk: "HAB", zephaniah: "ZEP", haggai: "HAG", zechariah: "ZEC", malachi: "MAL",
  matthew: "MAT", mark: "MRK", luke: "LUK", john: "JHN", acts: "ACT", romans: "ROM",
  "1 corinthians": "1CO", "2 corinthians": "2CO", galatians: "GAL", ephesians: "EPH",
  philippians: "PHP", colossians: "COL", "1 thessalonians": "1TH", "2 thessalonians": "2TH",
  "1 timothy": "1TI", "2 timothy": "2TI", titus: "TIT", philemon: "PHM", hebrews: "HEB",
  james: "JAS", "1 peter": "1PE", "2 peter": "2PE", "1 john": "1JN", "2 john": "2JN",
  "3 john": "3JN", jude: "JUD", revelation: "REV",
};

function parseOsisPart(raw) {
  const m = /^([1-3]?[A-Za-z]+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!m) return null;
  const book = OSIS_TO_USFM[m[1]];
  if (!book) return null;
  return { book, chapter: Number(m[2]), verse: Number(m[3]) };
}

function normOsisRef(raw) {
  const parts = raw.trim().split("-");
  const a = parseOsisPart(parts[0]);
  if (!a) return null;
  if (parts.length === 1) return `${a.book}.${a.chapter}.${a.verse}`;
  const b = parseOsisPart(parts[1]);
  if (!b || b.book !== a.book) return `${a.book}.${a.chapter}.${a.verse}`;
  if (b.chapter === a.chapter) {
    return b.verse === a.verse ? `${a.book}.${a.chapter}.${a.verse}` : `${a.book}.${a.chapter}.${a.verse}-${b.verse}`;
  }
  return `${a.book}.${a.chapter}.${a.verse}-${b.chapter}.${b.verse}`;
}

function parseHumanOverviewRef(raw) {
  const m = /^([1-3]?\s*[A-Za-z]+(?:\s+of\s+[A-Za-z]+)?)\s+(\d+):(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(raw.trim());
  if (!m) return null;
  const book = NAME_TO_USFM[m[1].toLowerCase()];
  if (!book) return null;
  const ch = Number(m[2]);
  const v1 = Number(m[3]);
  const v2 = m[4] ? Number(m[4]) : v1;
  return v2 > v1 ? `${book}.${ch}.${v1}-${v2}` : `${book}.${ch}.${v1}`;
}

// ---------------------------------------------------------------------------
// 1. OpenBible/TSK Cross-References (top 5 highest-voted per verse)
// ---------------------------------------------------------------------------
const xrefsByVerse = new Map();
const pushXref = (from, to, votes) => {
  if (!from || !to || from === to) return;
  if (!loadedVerseSet.has(from) && !EXTRA_ANCHOR_VERSES.has(from)) return;
  let arr = xrefsByVerse.get(from);
  if (!arr) {
    arr = [];
    xrefsByVerse.set(from, arr);
  }
  arr.push([to, votes]);
};

const openbibleXrefsPath = path.join(RB, ".tmp/openbible/cross_references.txt");
const crossTestamentByChap = new Map();
if (fs.existsSync(openbibleXrefsPath)) {
  const lines = fs.readFileSync(openbibleXrefsPath, "utf8").split("\n");
  for (let i = 1; i < lines.length; i++) {
    const [fromRaw, toRaw, votesRaw] = lines[i].split("\t");
    if (!fromRaw || !toRaw) continue;
    const votes = Number(votesRaw) || 0;
    if (votes < 2) continue;
    const from = normOsisRef(fromRaw);
    if (!from) continue;
    const to = normOsisRef(toRaw);
    if (!to) continue;
    if (loadedVerseSet.has(from) || EXTRA_ANCHOR_VERSES.has(from)) {
      pushXref(from, to, votes);
    }
    // Track top cross-testament (OT <-> NT) targets for EVERY chapter across all 66 books
    const fromBook = from.split(".")[0];
    const fromChap = from.split(".").slice(0, 2).join(".");
    const toBook = to.split(".")[0];
    if (fromBook && toBook && isOT(fromBook) !== isOT(toBook)) {
      let m = crossTestamentByChap.get(fromChap);
      if (!m) {
        m = new Map();
        crossTestamentByChap.set(fromChap, m);
      }
      const prev = m.get(to) || 0;
      if (votes > prev) m.set(to, votes);
    }
  }
}

// Supplement from vendor/overview/*/*.json (curated cross-refs + pericope sections!)
const sections = {};
for (const chap of loadedChapters) {
  const [bk, num] = chap.split(".");
  const ovPath = path.join(RB, `vendor/overview/${bk}/${num}.json`);
  if (!fs.existsSync(ovPath)) continue;
  const ov = JSON.parse(fs.readFileSync(ovPath, "utf8"));

  // Pericope sections
  const rawSecs = ov.chapter?.sections ?? [];
  const chapSections = [];
  for (const sec of rawSecs) {
    if (!sec.title || !sec.range) continue;
    const rm = /^(\d+)(?:\s*[-–—]\s*(\d+))?$/.exec(String(sec.range).trim());
    if (!rm) continue;
    const v1 = Number(rm[1]);
    const v2 = rm[2] ? Number(rm[2]) : v1;
    const ref = v2 > v1 ? `${chap}.${v1}-${v2}` : `${chap}.${v1}`;
    // Skip generic fallback titles that just repeat the chapter title ("Psalm 51")
    if (sec.title.toLowerCase() === String(ov.chapter?.title ?? "").toLowerCase()) continue;
    chapSections.push([ref, sec.title.trim()]);
  }
  if (chapSections.length > 0) sections[chap] = chapSections;

  // Curated overview cross-refs (boost slightly as fallback if OpenBible didn't cover a verse)
  for (const cr of ov.crossRefs ?? []) {
    const from = parseHumanOverviewRef(cr.from ?? "");
    if (!from) continue;
    for (const t of cr.to ?? []) {
      const to = parseHumanOverviewRef(t);
      if (to) pushXref(from, to, 15);
    }
  }
}

const xrefs = {};
for (const [ref, arr] of [...xrefsByVerse.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  arr.sort((a, b) => b[1] - a[1]);
  const seen = new Set();
  const top = [];
  for (const [to, votes] of arr) {
    if (seen.has(to)) continue;
    seen.add(to);
    top.push([to, votes]);
    if (top.length >= 5) break;
  }
  if (top.length > 0) xrefs[ref] = top;
}

// ---------------------------------------------------------------------------
// 2. Chapter Key Verses, OT<->NT Complements & Cross-Testament Starters (all 1,189 chapters)
// ---------------------------------------------------------------------------
const keyVersesRaw = JSON.parse(
  fs.readFileSync(path.join(RB, "ios/RouteBible/Resources/Data/chapter-key-verses.json"), "utf8"),
);
const keyVerses = {};
for (const [chap, vNum] of Object.entries(keyVersesRaw)) {
  if (typeof vNum === "number") {
    keyVerses[chap] = `${chap}.${vNum}`;
  }
}

const complementsRaw = JSON.parse(
  fs.readFileSync(path.join(RB, "ios/RouteBible/Resources/Data/chapter-complements.json"), "utf8"),
);
const complements = {};
for (const [chap, row] of Object.entries(complementsRaw)) {
  const echo = row?.echo;
  if (typeof echo === "string" && echo.length > 0) {
    complements[chap] = echo;
  }
}

const crossTestament = {};
for (const [chap, targetMap] of [...crossTestamentByChap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const echo = complements[chap];
  const echoBase = echo ? echo.split("-")[0] : "";
  const sorted = [...targetMap.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([ref]) => ref)
    .filter((ref) => ref !== echo && ref.split("-")[0] !== echoBase);
  const picked = [];
  const seenChapters = new Set();
  if (echo) seenChapters.add(echo.split(".").slice(0, 2).join("."));
  // Prefer distinct target chapters for broader cross-testament resonance
  for (const ref of sorted) {
    const ch = ref.split(".").slice(0, 2).join(".");
    if (seenChapters.has(ch)) continue;
    seenChapters.add(ch);
    picked.push(ref);
    if (picked.length >= 2) break;
  }
  if (picked.length < 2) {
    for (const ref of sorted) {
      if (picked.includes(ref)) continue;
      picked.push(ref);
      if (picked.length >= 2) break;
    }
  }
  if (picked.length > 0) crossTestament[chap] = picked;
}

// ---------------------------------------------------------------------------
// 3. Curated Scholarly Study `#tags` (BC1695 Proofs + Curated OpenBible Topics)
// ---------------------------------------------------------------------------
// High-signal core theological & Bible-study taxonomy anchored directly against route.bible's
// OpenBible topic-scores.txt + BC1695 proof texts so zero crowdsourced noise ever leaks in.
const SCHOLARLY_STUDY_TOPICS = new Set([
  "adoption", "affliction", "anger", "angels", "anointing", "anxiety", "apostles",
  "assurance", "atonement", "authority", "baptism", "beatitudes", "belief", "blessing",
  "blood", "body-of-christ", "boldness", "calling", "charity", "chesed", "christ",
  "church", "comfort", "commandments", "communion", "compassion", "condemnation",
  "confession", "conscience", "contentment", "conversion", "courage", "covenant",
  "creation", "cross", "darkness", "death", "deliverance", "devotion", "discernment",
  "discipleship", "discipline", "doubt", "election", "encouragement", "endurance",
  "eternal-life", "eternity", "evangelism", "evil", "exaltation", "exile", "faith",
  "faithfulness", "fall", "family", "fasting", "fear", "fear-of-god", "fellowship",
  "flesh", "forgiveness", "freedom", "fruit-of-the-spirit", "generosity", "gentiles",
  "gentleness", "giving", "glorification", "glory", "god", "goodness", "gospel", "grace",
  "gratitude", "grief", "guidance", "guilt", "healing", "heart", "heaven", "hell",
  "holiness", "holy-spirit", "hope", "hospitality", "humility", "idolatry", "image-of-god",
  "incarnation", "inheritance", "iniquity", "intercession", "israel", "jesus", "joy",
  "judgment", "justice", "justification", "kindness", "kingdom-of-god", "knowledge",
  "lamb-of-god", "law", "leadership", "liberty", "life", "light", "lords-supper", "love",
  "lovingkindness", "marriage", "meditation", "meekness", "mercy", "messiah", "ministry",
  "miracles", "mission", "missions", "new-birth", "new-creation", "new-covenant",
  "obedience", "old-covenant", "patience", "peace", "persecution", "perseverance", "praise",
  "prayer", "preaching", "predestination", "pride", "priesthood", "promise", "prophecy",
  "protection", "providence", "provision", "purity", "reconciliation", "redemption",
  "regeneration", "repentance", "rest", "restoration", "resurrection", "revelation",
  "reward", "righteousness", "sabbath", "sacrifice", "salvation", "sanctification",
  "satan", "savior", "scripture", "second-coming", "self-control", "servant", "service",
  "shepherd", "sin", "sovereignty", "spirit", "spiritual-gifts", "spiritual-warfare",
  "steadfast-love", "stewardship", "strength", "submission", "suffering", "temple",
  "temptation", "thanksgiving", "tithing", "tongues", "trials", "trinity", "trust",
  "truth", "union-with-christ", "unity", "victory", "warfare", "watchfulness", "weakness",
  "wickedness", "will-of-god", "wisdom", "witness", "word-of-god", "work", "works",
  "worship", "wrath", "zeal",
]);

const topicCuration = JSON.parse(
  fs.readFileSync(path.join(RB, ".tmp/origin-gold/topic-curation.json"), "utf8"),
);
const droppedTopics = new Set(topicCuration.drop || []);

const verseTopicsRaw = new Map();
const addRefTopic = (ref, slug, weight) => {
  if (!SCHOLARLY_STUDY_TOPICS.has(slug) || droppedTopics.has(slug)) return;
  const tag = `#${slug}`;
  let m = verseTopicsRaw.get(ref);
  if (!m) {
    m = new Map();
    verseTopicsRaw.set(ref, m);
  }
  m.set(tag, (m.get(tag) || 0) + weight);
};

// Index OpenBible topic-scores.txt onto loaded verses & chapters
const topicScoresPath = path.join(RB, "vendor/openbible/topic-scores.txt");
if (fs.existsSync(topicScoresPath)) {
  const lines = fs.readFileSync(topicScoresPath, "utf8").split("\n");
  for (let i = 1; i < lines.length; i++) {
    const [rawTopic, osis, scoreRaw] = lines[i].split("\t");
    if (!rawTopic || !osis) continue;
    const slug = rawTopic.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    if (!SCHOLARLY_STUDY_TOPICS.has(slug)) continue;
    const score = Number(scoreRaw) || 1;
    const parts = osis.trim().split("-");
    const a = parseOsisPart(parts[0]);
    if (!a) continue;
    const chap = `${a.book}.${a.chapter}`;
    if (!loadedChapterSet.has(chap)) continue;
    const b = parts[1] ? parseOsisPart(parts[1]) : a;
    const endV = b && b.book === a.book && b.chapter === a.chapter ? Math.min(b.verse, a.verse + 12) : a.verse;
    addRefTopic(chap, slug, score);
    for (let v = a.verse; v <= endV; v++) {
      const vr = `${chap}.${v}`;
      if (loadedVerseSet.has(vr)) addRefTopic(vr, slug, score * 2);
    }
  }
}

// Index BC1695 doctrinal proofs (`vendor/proofs/groups.json` + `bc1695-modernized`)
const NODE_TO_TAG = {
  "god.exists": "god", "god.one": "god", "god.spirit": "spirit", "god.trinity": "trinity",
  "god.holy": "holiness", "god.good": "goodness", "god.love": "love", "god.just": "justice",
  "god.faithful": "faithfulness", "god.sovereign": "sovereignty", "god.creator": "creation",
  "god.provides": "providence", "god.adopts": "adoption", "man.image": "image-of-god",
  "man.fallen": "fall", "evil.origin": "evil", "salvation.sin": "sin", "salvation.grace": "grace",
  "salvation.atonement": "atonement", "salvation.holy": "sanctification", "salvation.assurance": "assurance",
  "salvation.exchange": "justification", "scripture.inspired": "scripture", "scripture.reliable": "scripture",
  "scripture.sufficient": "scripture", "christ.deity": "christ", "christ.human": "incarnation",
  "christ.messiah": "messiah", "christ.suffered": "suffering", "christ.reigns": "kingdom-of-god",
  "christ.return": "second-coming", "resurrection.died": "cross", "resurrection.bodily": "resurrection",
  "spirit.convicts": "holy-spirit", "spirit.regenerates": "regeneration", "spirit.seals": "holy-spirit",
  "spirit.sanctifies": "sanctification",
};

const pgPath = path.join(RB, "vendor/proofs/groups.json");
const bcPath = path.join(RB, "vendor/proofs/bc1695-modernized.v0.1.71.json");
if (fs.existsSync(pgPath) && fs.existsSync(bcPath)) {
  const pg = JSON.parse(fs.readFileSync(pgPath, "utf8"));
  const bc = JSON.parse(fs.readFileSync(bcPath, "utf8"));
  const qToNodes = new Map();
  for (const g of pg.groups || []) {
    for (const qn of g.questions || []) qToNodes.set(qn, g.dagNodes || []);
  }
  for (const q of bc.questions || []) {
    const nodes = qToNodes.get(q.number) || [];
    const tags = [...new Set(nodes.map((n) => NODE_TO_TAG[n]).filter(Boolean))];
    if (tags.length === 0) continue;
    for (const seg of q.segments || []) {
      for (const r of seg.refs || []) {
        for (const osis of r.osis || []) {
          const a = parseOsisPart(osis.split("-")[0]);
          if (!a) continue;
          const chap = `${a.book}.${a.chapter}`;
          if (!loadedChapterSet.has(chap)) continue;
          const vr = `${chap}.${a.verse}`;
          for (const slug of tags) {
            addRefTopic(chap, slug, 4);
            if (loadedVerseSet.has(vr)) addRefTopic(vr, slug, 8);
          }
        }
      }
    }
  }
}

const verseTopics = {};
for (const [ref, map] of [...verseTopicsRaw.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
  const top = [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([tag]) => tag);
  if (top.length > 0) verseTopics[ref] = top;
}

const canonicalTopics = [...SCHOLARLY_STUDY_TOPICS].sort().map((s) => `#${s}`);

// ---------------------------------------------------------------------------
// 4. Biblical Entities from route-bible.sqlite (people, places, groups)
// ---------------------------------------------------------------------------
const sqlitePath = path.join(RB, "ios/RouteBible/Resources/Data/route-bible.sqlite");
let entities = [];
if (fs.existsSync(sqlitePath)) {
  const rawJson = execFileSync(
    "sqlite3",
    [
      "-json",
      sqlitePath,
      "SELECT name, kind, description, verses FROM entities WHERE verses >= 5 ORDER BY verses DESC LIMIT 400;",
    ],
    { encoding: "utf8" },
  );
  const rows = JSON.parse(rawJson || "[]");
  const seen = new Set();
  const summarize = (desc, kind) => {
    const clean = String(desc || "")
      .replace(/\s+/g, " ")
      .replace(/^["']|["']$/g, "")
      .trim();
    if (!clean) return kind;
    const firstSentence = clean.split(/(?<=[.!?])\s+/)[0] || clean;
    if (firstSentence.length <= 72) return firstSentence;
    const cut = firstSentence.slice(0, 70);
    const lastSpace = cut.lastIndexOf(" ");
    return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[,;:\s]+$/, "")}…`;
  };
  for (const r of rows) {
    const name = String(r.name || "").trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    const inCorpus = corpusEntityNames.has(name.toLowerCase());
    if (entities.length >= 180 && !inCorpus) continue;
    seen.add(name.toLowerCase());
    entities.push([name, r.kind || "entity", summarize(r.description, r.kind), Number(r.verses) || 0]);
  }
}

// ---------------------------------------------------------------------------
// 5. Reading Plans from route.bible
// ---------------------------------------------------------------------------
const plansPath = path.join(RB, "ios/RouteBible/Resources/Data/reading-plans.json");
const readingPlans = fs.existsSync(plansPath)
  ? JSON.parse(fs.readFileSync(plansPath, "utf8")).map((p) => p.name).filter(Boolean)
  : [];

const output = {
  source: "route.bible datasets (OpenBible.info CC-BY xrefs & topics, BSB chapter overviews, BC1695 proofs, biblical entities, reading plans)",
  xrefs,
  complements,
  crossTestament,
  sections,
  keyVerses,
  canonicalTopics,
  verseTopics,
  entities,
  readingPlans,
};

fs.writeFileSync(OUT_PATH, JSON.stringify(output), "utf8");
const publicOutPath = path.join(ROOT, "public/data/rb-suggestions.json");
if (fs.existsSync(path.dirname(publicOutPath))) {
  fs.writeFileSync(publicOutPath, JSON.stringify(output), "utf8");
}
const bytes = fs.statSync(OUT_PATH).size;
console.log(
  `Wrote ${path.relative(ROOT, OUT_PATH)} (${(bytes / 1024).toFixed(1)} KB): ` +
    `${Object.keys(xrefs).length} verse xrefs, ${Object.keys(sections).length} chapter section outlines, ` +
    `${Object.keys(complements).length} OT/NT echoes, ${Object.keys(crossTestament).length} cross-testament chapter maps, ` +
    `${Object.keys(keyVerses).length} key verses, ${Object.keys(verseTopics).length} topical verse maps, ` +
    `${canonicalTopics.length} canonical #tags, ${entities.length} entities, ${readingPlans.length} reading plans.`,
);
