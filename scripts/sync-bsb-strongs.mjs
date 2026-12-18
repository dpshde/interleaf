#!/usr/bin/env node
/**
 * Syncs CC0 Public Domain BSB word-to-Strong's alignment tables
 * (from BSB-publishing/bsb-data) across all 66 books in src/data/corpus.json,
 * enriched with OpenScriptures Strong's Hebrew & Greek canonical lemmas,
 * vowelized transliterations, and definitions.
 *
 * Outputs:
 * - Updates `strongs` arrays on every verse tuple in `src/data/corpus.json` (preserving curated entries first)
 * - Writes `src/data/strongs-lexicon.json` (full compact Strong's lexicon for Omnibox & lookup)
 * - Writes `src/data/strongs-align.json` (word-to-Strong's spans for all 66 books; sharded per book into public/data/strongs/{BOOK}.json by sync-agentic.mjs)
 */

import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const LEXICON_OUT_PATH = path.join(ROOT, "src/data/strongs-lexicon.json");
const ALIGN_OUT_PATH = path.join(ROOT, "src/data/strongs-align.json");

const OT_BOOKS = new Set([
  "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA", "1KI", "2KI",
  "1CH", "2CH", "EZR", "NEH", "EST", "JOB", "PSA", "PRO", "ECC", "SNG", "ISA", "JER",
  "LAM", "EZK", "DAN", "HOS", "JOL", "AMO", "OBA", "JON", "MIC", "NAM", "HAB", "ZEP",
  "HAG", "ZEC", "MAL",
]);

// High-frequency purely grammatical Strong's codes (articles, conjunctions, particles, pronouns)
// Excluded from verse-level chips & alignment spans to keep corpus compact and study results meaningful.
const GRAMMATICAL_STRONGS = new Set([
  // Greek articles, conjunctions, particles, prepositions, pronouns, "to be"
  "G3588", "G2532", "G1161", "G1063", "G1722", "G1519", "G1537", "G1909", "G4314", "G1223",
  "G575", "G5259", "G3326", "G2596", "G4012", "G3844", "G2193", "G846", "G1473", "G4771",
  "G3739", "G3778", "G1565", "G5100", "G5101", "G3754", "G2443", "G1487", "G1437", "G235",
  "G3756", "G3361", "G3761", "G3762", "G3767", "G1510", "G1096", "G3956", "G2228", "G5613",
  "G5618", "G3779", "G5124", "G3303", "G2531", "G3752", "G3765", "G3777", "G3568", "G1438",
  "G4572", "G2249", "G5210", "G1699", "G1700", "G2257", "G5216", "G4675", "G3748", "G5228",
  // Hebrew direct object marker, prepositions, conjunctions, particles, pronouns, "to be"
  "H853", "H854", "H9001", "H9002", "H9003", "H9009", "H834", "H3588", "H3605", "H413",
  "H5921", "H4480", "H3808", "H408", "H369", "H1931", "H589", "H595", "H859", "H1992",
  "H587", "H2088", "H2063", "H428", "H1961", "H559", "H3651", "H1571", "H518", "H5704",
  "H996", "H310", "H6440", "H2009", "H2005", "H4100", "H4310", "H3541", "H3863",
]);

const GREEK_MAP = {
  α: "a", β: "b", γ: "g", δ: "d", ε: "e", ζ: "z", η: "ē", θ: "th", ι: "i", κ: "k",
  λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t",
  υ: "y", φ: "ph", χ: "ch", ψ: "ps", ω: "ō",
};

const HEBREW_MAP = {
  א: "'", ב: "b", ג: "g", ד: "d", ה: "h", ו: "w", ז: "z", ח: "ch", ט: "t", י: "y",
  כ: "k", ך: "k", ל: "l", מ: "m", ם: "m", נ: "n", ן: "n", ס: "s", ע: "`", פ: "p",
  ף: "p", צ: "ts", ץ: "ts", ק: "q", ר: "r", ש: "sh", ת: "t",
};

function fallbackTransliterate(lemma, isHebrew) {
  const clean = lemma.normalize("NFD").replace(/[\u0300-\u036f\u0591-\u05c7]/g, "").toLowerCase();
  const map = isHebrew ? HEBREW_MAP : GREEK_MAP;
  let out = "";
  for (const ch of clean) {
    if (map[ch]) out += map[ch];
    else if (/[a-z]/.test(ch)) out += ch;
  }
  return out.replace(/^['`]+|['`]+$/g, "") || lemma;
}

/**
 * Converts OpenScriptures Strong's xlit/translit into clean, searchable human transliteration:
 * e.g. `Nachûwm` -> `Nachūm`, `nâcham` -> `nācham`, `ʼĕlôhîym` -> `elōhīm`, `chêçêd` -> `chēsēd`.
 */
function normalizeDictTranslit(raw, isHebrew) {
  if (!raw || typeof raw !== "string") return "";
  let s = raw.trim();
  if (isHebrew) {
    s = s
      .replace(/[ʼʻ'`´]/g, "")
      .replace(/ᵉ/g, "e")
      .replace(/ᵃ/g, "a")
      .replace(/ᵒ/g, "o")
      .replace(/ûw/gi, (m) => (m[0] === "Û" ? "Ū" : "ū"))
      .replace(/îy/gi, (m) => (m[0] === "Î" ? "Ī" : "ī"))
      .replace(/ôw/gi, (m) => (m[0] === "Ô" ? "Ō" : "ō"))
      .replace(/êy/gi, (m) => (m[0] === "Ê" ? "Ē" : "ē"))
      .replace(/ç/g, "s")
      .replace(/Ç/g, "S")
      .replace(/â/g, "ā")
      .replace(/Â/g, "Ā")
      .replace(/ê/g, "ē")
      .replace(/Ê/g, "Ē")
      .replace(/î/g, "ī")
      .replace(/Î/g, "Ī")
      .replace(/ô/g, "ō")
      .replace(/Ô/g, "Ō")
      .replace(/û/g, "ū")
      .replace(/Û/g, "Ū")
      .replace(/ă/g, "a")
      .replace(/ĕ/g, "e")
      .replace(/ŏ/g, "o")
      .replace(/\s+/g, " ")
      .trim();
  } else {
    s = s.replace(/[ʼʻ'`´]/g, "").replace(/\s+/g, " ").trim();
  }
  return s;
}

function cleanBsbGloss(raw) {
  return raw
    .replace(/\[[^\]]*\]|\{[^}]*\}/g, " ")
    .replace(/['’]s\b/gi, "")
    .replace(/[“”"‘’'`(),.;:!?—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanBsbSpan(raw) {
  return raw
    .replace(/\[([^\]]*)\]|\{([^}]*)\}/g, "$1$2")
    .replace(/^[“”"'‘’(\s.,;:!?—–-]+|[“”"'‘’)\s.,;:!?—–-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseKjvDefGlosses(raw) {
  if (!raw || typeof raw !== "string") return [];
  const cleaned = raw
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/[X+]\s+/g, "")
    .replace(/\.$/, "");
  const out = [];
  const seen = new Set();
  for (const part of cleaned.split(/[,;]/)) {
    const w = part.replace(/^[\s-]+|[\s-]+$/g, "").replace(/\s+/g, " ").trim();
    if (!w || w.length < 2 || w.length > 26) continue;
    const low = w.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(w);
    if (out.length >= 4) break;
  }
  return out;
}

const ENGLISH_FUNC_PREFIXES = /^(?:the|a|an|of|to|in|for|and|or|but|with|by|from|on|at|as|is|are|was|were|be|been|that|which|who|his|her|its|their|our|your|my|not|no|o|then|now|so|about|into|onto|upon|against|toward|towards|before|after|under|over)\s+/i;

function coreWordFromSpan(span) {
  let s = span.trim();
  for (let i = 0; i < 3; i++) {
    const next = s.replace(ENGLISH_FUNC_PREFIXES, "").trim();
    if (next && next !== s) s = next;
    else break;
  }
  return s;
}

function normalizeStrongCodesInText(s) {
  return s.replace(/\b([GH])0*(\d+)\b/g, (_, p, num) => `${p.toUpperCase()}${Number(num)}`);
}

function balanceParens(s) {
  let depth = 0;
  for (const ch of s) {
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
  }
  return depth > 0 ? `${s}${")".repeat(depth)}` : s;
}

function cleanStrongsDefText(raw) {
  if (!raw || typeof raw !== "string") return "";
  let s = raw
    .replace(/\{([^}]*)\}/g, "$1")
    .replace(/\[\s*\]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^\s*[:;,.\s-]+|\s+$/g, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
  if (!s) return "";
  s = balanceParens(normalizeStrongCodesInText(s));
  if (/^[a-z]/.test(s) && !/^(?:i\.e\.|e\.g\.)/i.test(s)) {
    s = s[0].toUpperCase() + s.slice(1);
  }
  return s;
}

function cleanStrongsDerivText(raw) {
  if (!raw || typeof raw !== "string") return "";
  let s = raw
    .replace(/\bor\s*\([^)]*\)\s*\[\]\s*;?\s*/gi, "")
    .replace(/\[\s*\]/g, "")
    .replace(/\s+/g, " ")
    .replace(/^\s*[:;,.\s-]+|[;.\s]+$/g, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
  if (!s) return "";
  return balanceParens(normalizeStrongCodesInText(s));
}

function extractStrongsDefAndDeriv(dict) {
  if (!dict) return { definition: "", derivation: "" };
  let definition = cleanStrongsDefText(dict.strongs_def);
  let derivation = cleanStrongsDerivText(dict.derivation);
  if (!definition && derivation) {
    // Some OpenScriptures Greek entries place both origin and definition inside `derivation`.
    const semiIdx = derivation.indexOf(";");
    const dotMatch = /(?<!\bi\.e)(?<!\be\.g)(?<!\betc)\.\s+/.exec(derivation);
    const dotIdx = dotMatch ? dotMatch.index : -1;
    if (semiIdx > 0 && semiIdx < derivation.length - 6) {
      definition = cleanStrongsDefText(derivation.slice(semiIdx + 1));
      derivation = cleanStrongsDerivText(derivation.slice(0, semiIdx));
    } else if (dotIdx > 0 && dotIdx < derivation.length - 6) {
      definition = cleanStrongsDefText(derivation.slice(dotIdx + 2));
      derivation = cleanStrongsDerivText(derivation.slice(0, dotIdx));
    } else {
      definition = cleanStrongsDefText(derivation);
      derivation = "";
    }
  }
  return { definition, derivation };
}

function toCompactLexiconTuple(code, lemma, translit, gloss, definition, derivation) {
  if (derivation) return [code, lemma, translit, gloss, definition || "", derivation];
  if (definition) return [code, lemma, translit, gloss, definition];
  return [code, lemma, translit, gloss];
}

function appendReferencedRootEntries(lexiconRows, addedCodes, hebrewDict, greekDict) {
  const refCodes = new Set();
  const scan = (txt) => {
    if (!txt) return;
    for (const m of txt.matchAll(/\b([GH])0*(\d+)\b/g)) {
      refCodes.add(`${m[1].toUpperCase()}${Number(m[2])}`);
    }
  };
  for (const row of lexiconRows) {
    scan(row[4]);
    scan(row[5]);
  }
  const missing = Array.from(refCodes)
    .filter((c) => !addedCodes.has(c))
    .sort((a, b) => a.localeCompare(b));
  let added = 0;
  for (const code of missing) {
    const isHebrew = code.startsWith("H");
    const dict = isHebrew ? hebrewDict[code] : greekDict[code];
    if (!dict) continue;
    const lemma = (dict.lemma && String(dict.lemma).trim()) || code;
    const rawTranslit = isHebrew ? dict.xlit : dict.translit;
    const translit = normalizeDictTranslit(rawTranslit, isHebrew) || fallbackTransliterate(lemma, isHebrew);
    const glosses = parseKjvDefGlosses(dict.kjv_def);
    const { definition, derivation } = extractStrongsDefAndDeriv(dict);
    const gloss = glosses.join(", ") || (definition ? definition.split(/[;,.]/)[0].trim().slice(0, 32) : code);
    addedCodes.add(code);
    lexiconRows.push(toCompactLexiconTuple(code, lemma, translit, gloss, definition, derivation));
    added++;
  }
  return added;
}

function parseOpenScripturesJs(src) {
  const start = src.indexOf("{");
  const end = src.lastIndexOf("}");
  if (start === -1 || end === -1) throw new Error("Failed to parse OpenScriptures dictionary JSON");
  return JSON.parse(src.slice(start, end + 1));
}

async function fetchOpenScripturesDictionaries() {
  const hebrewUrl =
    "https://raw.githubusercontent.com/openscriptures/strongs/master/hebrew/strongs-hebrew-dictionary.js";
  const greekUrl =
    "https://raw.githubusercontent.com/openscriptures/strongs/master/greek/strongs-greek-dictionary.js";
  process.stdout.write("Fetching OpenScriptures Hebrew & Greek Strong's dictionaries... ");
  const [hResp, gResp] = await Promise.all([fetch(hebrewUrl), fetch(greekUrl)]);
  if (!hResp.ok) throw new Error(`Failed to fetch Hebrew dict: ${hResp.status}`);
  if (!gResp.ok) throw new Error(`Failed to fetch Greek dict: ${gResp.status}`);
  const [hText, gText] = await Promise.all([hResp.text(), gResp.text()]);
  const hebrew = parseOpenScripturesJs(hText);
  const greek = parseOpenScripturesJs(gText);
  console.log(`${Object.keys(hebrew).length} Hebrew + ${Object.keys(greek).length} Greek entries`);
  return { hebrew, greek };
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function enrichExistingLexiconOnly() {
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const existingLex = JSON.parse(fs.readFileSync(LEXICON_OUT_PATH, "utf8"));
  const existingAlign = fs.existsSync(ALIGN_OUT_PATH)
    ? JSON.parse(fs.readFileSync(ALIGN_OUT_PATH, "utf8"))
    : null;

  const { hebrew: hebrewDict, greek: greekDict } = await fetchOpenScripturesDictionaries();

  for (const s of corpus.strongsLexicon) {
    const code = s.code.toUpperCase();
    const dict = code.startsWith("H") ? hebrewDict[code] : greekDict[code];
    const { definition, derivation } = extractStrongsDefAndDeriv(dict);
    if (definition) s.definition = definition;
    if (derivation) s.derivation = derivation;
  }

  const lexiconRows = [];
  const addedCodes = new Set();
  for (const row of existingLex.lexicon ?? []) {
    const code = String(row[0]).toUpperCase();
    if (addedCodes.has(code)) continue;
    addedCodes.add(code);
    const dict = code.startsWith("H") ? hebrewDict[code] : greekDict[code];
    const { definition, derivation } = extractStrongsDefAndDeriv(dict);
    lexiconRows.push(toCompactLexiconTuple(code, row[1], row[2], row[3], definition, derivation));
  }

  const addedRoots = appendReferencedRootEntries(lexiconRows, addedCodes, hebrewDict, greekDict);
  const source =
    "BSB CC0 Public Domain (BSB-publishing/bsb-data) + OpenScriptures Strong's Lexicon (CC-BY-SA)";

  fs.writeFileSync(CORPUS_PATH, JSON.stringify(corpus));
  fs.writeFileSync(
    LEXICON_OUT_PATH,
    JSON.stringify({
      source,
      lexicon: lexiconRows,
    }),
  );
  if (existingAlign) {
    fs.writeFileSync(
      ALIGN_OUT_PATH,
      JSON.stringify({
        source,
        lexicon: lexiconRows,
        verses: existingAlign.verses,
      }),
    );
  }

  const withDef = lexiconRows.filter((r) => Boolean(r[4])).length;
  const withDeriv = lexiconRows.filter((r) => Boolean(r[5])).length;
  const lexKb = (fs.statSync(LEXICON_OUT_PATH).size / 1024).toFixed(1);
  const alignMb = fs.existsSync(ALIGN_OUT_PATH)
    ? (fs.statSync(ALIGN_OUT_PATH).size / 1e6).toFixed(2)
    : "n/a";
  console.log(
    `Enriched ${lexiconRows.length.toLocaleString()} Strong's entries (+${addedRoots} referenced roots): ${withDef.toLocaleString()} definitions, ${withDeriv.toLocaleString()} derivations.`,
  );
  console.log(`Sizes: strongs-lexicon.json ${lexKb} KB | strongs-align.json ${alignMb} MB`);
}

async function main() {
  if (process.argv.includes("--lexicon-only")) {
    await enrichExistingLexiconOnly();
    return;
  }
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const isTupleFormat = Array.isArray(corpus.verses[0]);

  const verseRefs = new Set();
  const booksSet = new Set();
  for (const v of corpus.verses) {
    const ref = isTupleFormat ? v[0] : v.ref;
    const book = isTupleFormat ? ref.split(".")[0] : v.book;
    verseRefs.add(ref);
    booksSet.add(book);
  }
  const books = Array.from(booksSet);

  const { hebrew: hebrewDict, greek: greekDict } = await fetchOpenScripturesDictionaries();

  // code -> { lemmaCounts: Map, glossCounts: Map, isHebrew: boolean }
  const codeStats = new Map();
  // ref -> Array<[bsbPhrase, code]>
  const verseAligns = new Map();
  const verseStrongsOrder = new Map();

  console.log(`Fetching BSB alignment TSVs for ${books.length} books...`);
  const fetchedBooks = await mapPool(books, 8, async (book) => {
    const isHebrew = OT_BOOKS.has(book);
    const dir = isHebrew ? "hebrew-tsv" : "greek-tsv";
    const url = `https://raw.githubusercontent.com/BSB-publishing/bsb-data/main/output/base/${dir}/${book}.tsv`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch ${url}: ${resp.status}`);
    const tsv = await resp.text();
    return { book, isHebrew, tsv };
  });

  let totalTokens = 0;
  for (const { book, isHebrew, tsv } of fetchedBooks) {
    const lines = tsv.split(/\r?\n/);
    let matchedRows = 0;
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;
      const cols = line.split("\t");
      if (cols.length < 7) continue;
      const [, ch, vs, , origWord, rawStrong, rawBsb] = cols;
      const ref = `${book}.${ch}.${vs}`;
      if (!verseRefs.has(ref)) continue;

      const strongMatch = /^([GH])0*(\d+)/i.exec((rawStrong || "").trim());
      if (!strongMatch) continue;
      const code = `${strongMatch[1].toUpperCase()}${strongMatch[2]}`;
      if (GRAMMATICAL_STRONGS.has(code)) continue;

      const bsbSpan = cleanBsbSpan(rawBsb || "");
      const hasSpan = Boolean(bsbSpan && bsbSpan !== "-");

      matchedRows++;
      totalTokens++;

      if (!verseStrongsOrder.has(ref)) verseStrongsOrder.set(ref, new Set());
      verseStrongsOrder.get(ref).add(code);

      if (hasSpan) {
        const corePhrase = coreWordFromSpan(bsbSpan);
        if (corePhrase.length >= 2) {
          let list = verseAligns.get(ref);
          if (!list) {
            list = [];
            verseAligns.set(ref, list);
          }
          if (!list.some(([p, c]) => p.toLowerCase() === corePhrase.toLowerCase() && c === code)) {
            list.push([corePhrase, code]);
          }
        }
      }

      let st = codeStats.get(code);
      if (!st) {
        st = { lemmaCounts: new Map(), glossCounts: new Map(), isHebrew };
        codeStats.set(code, st);
      }
      const lemma = (origWord || "").replace(/[׃.,;·]/g, "").trim();
      if (lemma) st.lemmaCounts.set(lemma, (st.lemmaCounts.get(lemma) ?? 0) + 1);
      if (hasSpan) {
        const glossWord = coreWordFromSpan(cleanBsbGloss(rawBsb || "")).trim();
        if (glossWord && glossWord.length >= 2 && glossWord.length <= 28) {
          // Preserve case for proper names / LORD, fold otherwise
          const key = /^[A-Z]/.test(glossWord) ? glossWord : glossWord.toLowerCase();
          st.glossCounts.set(key, (st.glossCounts.get(key) ?? 0) + 1);
        }
      }
    }
    if (matchedRows === 0) {
      console.warn(`Warning: 0 matched tokens for ${book}`);
    }
  }
  console.log(`Processed ${totalTokens.toLocaleString()} content tokens across ${books.length} books.`);

  // Build compact lexicon array: curated entries first, then all occurring Strong's sorted by frequency
  const lexiconRows = [];
  const addedCodes = new Set();
  for (const s of corpus.strongsLexicon) {
    const code = s.code.toUpperCase();
    const dict = code.startsWith("H") ? hebrewDict[code] : greekDict[code];
    const { definition, derivation } = extractStrongsDefAndDeriv(dict);
    if (definition) s.definition = definition;
    if (derivation) s.derivation = derivation;
    addedCodes.add(code);
    lexiconRows.push(toCompactLexiconTuple(code, s.lemma, s.translit, s.gloss, definition, derivation));
  }

  const extraCodes = Array.from(codeStats.entries())
    .filter(([code]) => !addedCodes.has(code))
    .map(([code, st]) => {
      const dict = st.isHebrew ? hebrewDict[code] : greekDict[code];
      const topSurfaceLemma =
        Array.from(st.lemmaCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? code;
      const lemma = (dict?.lemma && String(dict.lemma).trim()) || topSurfaceLemma;
      const rawTranslit = st.isHebrew ? dict?.xlit : dict?.translit;
      const translit =
        normalizeDictTranslit(rawTranslit, st.isHebrew) ||
        fallbackTransliterate(lemma, st.isHebrew);

      // Prefer top BSB glosses (modern English), supplemented by OpenScriptures KJV glosses
      const bsbGlosses = Array.from(st.glossCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([g]) => g);
      const dictGlosses = parseKjvDefGlosses(dict?.kjv_def);
      const mergedGlosses = [];
      const seenGloss = new Set();
      for (const g of [...bsbGlosses, ...dictGlosses]) {
        const low = g.toLowerCase();
        if (seenGloss.has(low)) continue;
        seenGloss.add(low);
        mergedGlosses.push(g);
        if (mergedGlosses.length >= 3) break;
      }

      const { definition, derivation } = extractStrongsDefAndDeriv(dict);
      const totalFreq = Array.from(st.lemmaCounts.values()).reduce((a, b) => a + b, 0);
      return {
        code,
        lemma,
        translit,
        gloss: mergedGlosses.join(", ") || code,
        definition,
        derivation,
        freq: totalFreq,
      };
    })
    .sort((a, b) => b.freq - a.freq || a.code.localeCompare(b.code));

  for (const e of extraCodes) {
    addedCodes.add(e.code);
    lexiconRows.push(toCompactLexiconTuple(e.code, e.lemma, e.translit, e.gloss, e.definition, e.derivation));
  }

  appendReferencedRootEntries(lexiconRows, addedCodes, hebrewDict, greekDict);

  // Update every verse in corpus.json to preserve existing curated Strong's + append real BSB Strong's
  let coveredVerses = 0;
  const versesOut = {};
  for (let i = 0; i < corpus.verses.length; i++) {
    const v = corpus.verses[i];
    const ref = isTupleFormat ? v[0] : v.ref;
    const prevStrongs = isTupleFormat ? (Array.isArray(v[4]) ? v[4] : []) : (v.strongs ?? []);
    const aligned = verseAligns.get(ref) ?? [];
    const bsbCodes = Array.from(verseStrongsOrder.get(ref) ?? []);

    // Keep curated codes first, then BSB content codes (so curated chips stay prominent)
    const seen = new Set(prevStrongs);
    const merged = [...prevStrongs];
    for (const code of bsbCodes) {
      if (!seen.has(code)) {
        seen.add(code);
        merged.push(code);
      }
    }

    if (isTupleFormat) {
      const ents = Array.isArray(v[3]) ? v[3] : [];
      const nextRow = [v[0], v[1], v[2]];
      if (ents.length > 0 || merged.length > 0) nextRow.push(ents);
      if (merged.length > 0) nextRow.push(merged);
      corpus.verses[i] = nextRow;
    } else {
      v.strongs = merged;
    }

    if (merged.length > 0) coveredVerses++;
    if (aligned.length > 0) {
      versesOut[ref] = aligned;
    }
  }

  const source =
    "BSB CC0 Public Domain (BSB-publishing/bsb-data) + OpenScriptures Strong's Lexicon (CC-BY-SA)";

  fs.writeFileSync(CORPUS_PATH, JSON.stringify(corpus));
  fs.writeFileSync(
    LEXICON_OUT_PATH,
    JSON.stringify({
      source,
      lexicon: lexiconRows,
    }),
  );
  fs.writeFileSync(
    ALIGN_OUT_PATH,
    JSON.stringify({
      source,
      lexicon: lexiconRows,
      verses: versesOut,
    }),
  );

  const corpusMb = (fs.statSync(CORPUS_PATH).size / 1e6).toFixed(2);
  const lexKb = (fs.statSync(LEXICON_OUT_PATH).size / 1024).toFixed(1);
  const alignMb = (fs.statSync(ALIGN_OUT_PATH).size / 1e6).toFixed(2);
  console.log(
    `Done: ${coveredVerses.toLocaleString()}/${corpus.verses.length.toLocaleString()} verses (${Math.round((coveredVerses / corpus.verses.length) * 100)}%) covered, ${lexiconRows.length.toLocaleString()} Strong's entries.`,
  );
  console.log(`Sizes: corpus.json ${corpusMb} MB | strongs-lexicon.json ${lexKb} KB | strongs-align.json ${alignMb} MB`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
