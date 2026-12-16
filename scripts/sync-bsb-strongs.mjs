#!/usr/bin/env node
/**
 * One-shot sync of CC0 Public Domain BSB word-to-Strong's alignment tables
 * (from BSB-publishing/bsb-data) for the 32 chapters loaded in src/data/corpus.json.
 *
 * Outputs:
 * - Updates `strongs` arrays on every verse in `src/data/corpus.json` (preserving curated entries)
 * - Writes `src/data/strongs-align.json` containing:
 *     {
 *       lexicon: [[code, lemma, translit, gloss], ...],
 *       verses: { "ROM.8.1": [["condemnation", "G2631"], ["Christ", "G5547"], ...], ... }
 *     }
 */

import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const OUT_PATH = path.join(ROOT, "src/data/strongs-align.json");

const OT_BOOKS = new Set([
  "GEN", "EXO", "LEV", "NUM", "DEU", "JOS", "JDG", "RUT", "1SA", "2SA", "1KI", "2KI",
  "1CH", "2CH", "EZR", "NEH", "EST", "JOB", "PSA", "PRO", "ECC", "SNG", "ISA", "JER",
  "LAM", "EZK", "DAN", "HOS", "JOL", "AMO", "OBA", "JON", "MIC", "NAM", "HAB", "ZEP",
  "HAG", "ZEC", "MAL",
]);

// High-frequency purely grammatical Strong's codes (articles, conjunctions, particles, pronouns)
// Excluded from the top "interesting lemmas" summary chips, while still kept if explicitly matched!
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

function transliterate(lemma, isHebrew) {
  const clean = lemma.normalize("NFD").replace(/[\u0300-\u036f\u0591-\u05c7]/g, "").toLowerCase();
  const map = isHebrew ? HEBREW_MAP : GREEK_MAP;
  let out = "";
  for (const ch of clean) {
    if (map[ch]) out += map[ch];
    else if (/[a-z]/.test(ch)) out += ch;
  }
  return out.replace(/^['`]+|['`]+$/g, "") || lemma;
}

function cleanBsbGloss(raw) {
  return raw
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[“”"‘’'`(),.;:!?—–-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanBsbSpan(raw) {
  return raw
    .replace(/\[([^\]]*)\]/g, "$1")
    .replace(/^[“”"'‘’(\s.,;:!?—–-]+|[“”"'‘’)\s.,;:!?—–-]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const ENGLISH_FUNC_PREFIXES = /^(?:the|a|an|of|to|in|for|and|or|but|with|by|from|on|at|as|is|are|was|were|be|been|that|which|who|his|her|its|their|our|your|my|not|no)\s+/i;

function coreWordFromSpan(span) {
  let s = span.trim();
  for (let i = 0; i < 3; i++) {
    const next = s.replace(ENGLISH_FUNC_PREFIXES, "").trim();
    if (next && next !== s) s = next;
    else break;
  }
  return s;
}

async function main() {
  const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
  const verseRefs = new Set(corpus.verses.map((v) => v.ref));
  const books = Array.from(new Set(corpus.verses.map((v) => v.book)));

  // Preserve curated lexicon entries (high-quality glosses & transliterations)
  const curatedByCode = new Map(corpus.strongsLexicon.map((s) => [s.code.toUpperCase(), s]));

  // code -> { lemmaCounts: Map, glossCounts: Map, isHebrew: boolean }
  const codeStats = new Map();
  // ref -> Array<[bsbPhrase, code]>
  const verseAligns = new Map();
  const verseStrongsOrder = new Map();

  for (const book of books) {
    const isHebrew = OT_BOOKS.has(book);
    const dir = isHebrew ? "hebrew-tsv" : "greek-tsv";
    const url = `https://raw.githubusercontent.com/BSB-publishing/bsb-data/main/output/base/${dir}/${book}.tsv`;
    process.stdout.write(`Fetching ${book} (${dir})... `);
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch ${url}: ${resp.status}`);
    const tsv = await resp.text();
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
      const bsbSpan = cleanBsbSpan(rawBsb || "");
      if (!bsbSpan || bsbSpan === "-") continue;

      matchedRows++;

      if (!verseAligns.has(ref)) verseAligns.set(ref, []);
      if (!verseStrongsOrder.has(ref)) verseStrongsOrder.set(ref, new Set());

      // Keep every content-bearing alignment (and grammatical ones only if non-empty word)
      const corePhrase = coreWordFromSpan(bsbSpan);
      if (corePhrase.length >= 2 && !GRAMMATICAL_STRONGS.has(code)) {
        const list = verseAligns.get(ref);
        // Dedupe exact (phrase, code) inside same verse
        if (!list.some(([p, c]) => p.toLowerCase() === corePhrase.toLowerCase() && c === code)) {
          list.push([corePhrase, code]);
        }
        verseStrongsOrder.get(ref).add(code);
      }

      // Collect lexicon stats for every non-grammatical Strong's code
      if (!GRAMMATICAL_STRONGS.has(code)) {
        let st = codeStats.get(code);
        if (!st) {
          st = { lemmaCounts: new Map(), glossCounts: new Map(), isHebrew };
          codeStats.set(code, st);
        }
        const lemma = (origWord || "").replace(/[׃.,;·]/g, "").trim();
        if (lemma) st.lemmaCounts.set(lemma, (st.lemmaCounts.get(lemma) ?? 0) + 1);
        const glossWord = coreWordFromSpan(cleanBsbGloss(rawBsb || "")).toLowerCase();
        if (glossWord && glossWord.length >= 2 && glossWord.length <= 28) {
          st.glossCounts.set(glossWord, (st.glossCounts.get(glossWord) ?? 0) + 1);
        }
      }
    }
    console.log(`${matchedRows} aligned tokens`);
  }

  // Build compact lexicon array: curated entries first, then all corpus Strong's sorted by frequency
  const lexiconRows = [];
  const addedCodes = new Set();
  for (const s of corpus.strongsLexicon) {
    const code = s.code.toUpperCase();
    addedCodes.add(code);
    lexiconRows.push([code, s.lemma, s.translit, s.gloss]);
  }

  const extraCodes = Array.from(codeStats.entries())
    .filter(([code]) => !addedCodes.has(code))
    .map(([code, st]) => {
      const topLemma = Array.from(st.lemmaCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? code;
      const topGlosses = Array.from(st.glossCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([g]) => g);
      const totalFreq = Array.from(st.lemmaCounts.values()).reduce((a, b) => a + b, 0);
      return {
        code,
        lemma: topLemma,
        translit: transliterate(topLemma, st.isHebrew),
        gloss: topGlosses.join(", ") || code,
        freq: totalFreq,
      };
    })
    .sort((a, b) => b.freq - a.freq || a.code.localeCompare(b.code));

  for (const e of extraCodes) {
    lexiconRows.push([e.code, e.lemma, e.translit, e.gloss]);
  }

  // Update every verse in corpus.json to preserve existing curated Strong's + append real BSB Strong's
  let coveredVerses = 0;
  const versesOut = {};
  for (const v of corpus.verses) {
    const existing = new Set(v.strongs ?? []);
    const aligned = verseAligns.get(v.ref) ?? [];
    for (const code of verseStrongsOrder.get(v.ref) ?? []) {
      existing.add(code);
    }
    // Keep curated codes first, then BSB content codes (so curated chips stay prominent)
    const merged = [
      ...(v.strongs ?? []),
      ...Array.from(existing).filter((c) => !(v.strongs ?? []).includes(c)),
    ];
    v.strongs = merged;
    if (merged.length > 0) coveredVerses++;
    if (aligned.length > 0) {
      versesOut[v.ref] = aligned;
    }
  }

  fs.writeFileSync(CORPUS_PATH, JSON.stringify(corpus));
  fs.writeFileSync(
    OUT_PATH,
    JSON.stringify({
      source: "BSB CC0 Public Domain (BSB-publishing/bsb-data)",
      lexicon: lexiconRows,
      verses: versesOut,
    }),
  );

  const bytes = fs.statSync(OUT_PATH).size;
  console.log(
    `Done: ${coveredVerses}/${corpus.verses.length} verses (${Math.round((coveredVerses / corpus.verses.length) * 100)}%) covered, ${lexiconRows.length} Strong's entries, ${(bytes / 1024).toFixed(1)} KB (${OUT_PATH})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
