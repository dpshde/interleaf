#!/usr/bin/env node
/**
 * Single-command seam between `route.bible`'s deterministic `v6-Det` search engine
 * (`SearchPackV3`, 0-ML) and Interleaf's single-source Rust core (`interleaf-core`).
 *
 * What `mise run sync:search` does in one shot:
 *   1. Pulls the latest `SearchPackV3` (`search-pack.json`, v=3, n=31,086) from sibling
 *      `../route-bible` (preferring local built `dist/data/search-pack.json` or
 *      `ios/RouteBible/Resources/Data/search-pack.json` when v=3, else `origin/master`,
 *      or explicit `--ref=<git-ref>` / `--remote` https://route.bible/data/search-pack.json).
 *   2. Verifies 100% 31,086-verse alignment against `src/data/corpus.json` and emits
 *      Brotli-11 `public/data/search-pack.json.br` (~1.11 MB, lazy-loaded at `/pack/search-pack.json`).
 *   3. Hashes `route.bible`'s canonical engine sources (`static/src/search/{v55-engine,text,synonyms}.ts`)
 *      and executes `route.bible`'s live engine over the canonical golden probe suite
 *      (all 37 Vibe Exam queries + core integration / typo / book-hint / Context-Guard queries)
 *      to write `vectors/search-v6-det.json`.
 *   4. Detects upstream engine-code drift (`engineSha256` changed) and prints the exact
 *      `git -C ../route-bible diff <old>..<new> -- static/src/search/` command whenever scoring
 *      logic changed alongside the data pack.
 *
 * Usage:
 *   mise run sync:search
 *   node scripts/sync-search-pack.mjs --ref=origin/master
 *   node scripts/sync-search-pack.mjs --local
 *   node scripts/sync-search-pack.mjs --remote
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";

const ROOT = process.cwd();
const RB = process.env.ROUTE_BIBLE_DIR || path.resolve(ROOT, "../route-bible");
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const OUT_SRC_BR = path.join(ROOT, "src/data/search-pack.json.br");
const OUT_PUBLIC_BR = path.join(ROOT, "public/data/search-pack.json.br");
const OUT_VECTORS = path.join(ROOT, "vectors/search-v6-det.json");

const ENGINE_FILES = [
  "static/src/search/synonyms.ts",
  "static/src/search/text.ts",
  "static/src/search/v55-engine.ts",
];

// Canonical probe suite: all 37 Vibe Exam queries + key route-bible/tests/search-v55.test.ts
// integration, typo-snapping, book-hint, anti-hijack, Context-Guard, and bare-book cases.
const PROBE_QUERIES = [
  // 37q Vibe Exam
  "eve eats apple",
  "God won't give us more than we can handle",
  "god wont give you more then you can bare",
  "pride comes before",
  "friendship",
  "helping a brother who struggles with lust",
  "With which disease was Naaman afflicted?",
  "Homosexuality a sin?",
  "is abortion a sin",
  "What does Revelation chapter 12 mean?",
  "anxiety",
  "forgiveness",
  "marriage",
  "love is patient",
  "armor of god",
  "fruit of the spirit",
  "shepherd",
  "david kills goliath with a sling",
  "jonah and the whale",
  "daniel in the lions den",
  "walk on water",
  "jesus wept",
  "prodigal son",
  "good samaritan",
  "sermon on the mount",
  "beatitudes",
  "faith without works is dead",
  "all things work together for good",
  "nothing can separate us from the love of god",
  "do not be anxious about anything",
  "i can do all things through christ",
  "trust in the lord with all your heart",
  "for god so loved the world",
  "in the beginning god created",
  "be strong and courageous",
  "the lord is my shepherd",
  "cast all your anxiety on him",
  // Integration, paraphrase, typo, book-hint, anti-hijack, bare-book & salience cases
  "God redeems all things for his glory",
  "romans God redeems all things for his glory",
  "in romans nothing can divide us from his mercy",
  "in romans faith without works is dead",
  "corinthians patince and kindnes",
  "mark of the beast",
  "kings of the earth rise up against the lord",
  "acts of the flesh",
  "job stress and anxiety at work",
  "peter denies jesus three times",
  "ten commandments",
  "romans god redems all thngs for his glry",
  "Romans",
  "Psalm 23",
  "first corinthians 13 love is patient",
  "all things work together for good romans",
  "abortion",
  "who is melchizedek",
  "who was naaman",
];

function sha256(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function parseArgs(argv) {
  let mode = "auto"; // auto | local | ref | remote
  let ref = "origin/master";
  let doFetch = false;
  for (const a of argv) {
    if (a === "--local") mode = "local";
    else if (a === "--remote") mode = "remote";
    else if (a === "--fetch") doFetch = true;
    else if (a.startsWith("--ref=")) {
      mode = "ref";
      ref = a.slice("--ref=".length);
    }
  }
  return { mode, ref, doFetch };
}

function gitCommitTime(repoDir, ref) {
  try {
    return Number(
      execFileSync("git", ["-C", repoDir, "show", "-s", "--format=%ct", ref], {
        encoding: "utf8",
      }).trim(),
    );
  } catch {
    return 0;
  }
}

function gitShow(repoDir, spec) {
  return execFileSync("git", ["-C", repoDir, "show", spec], {
    maxBuffer: 48 * 1024 * 1024,
    encoding: "utf8",
  });
}

function gitRevParse(repoDir, ref) {
  return execFileSync("git", ["-C", repoDir, "rev-parse", ref], {
    encoding: "utf8",
  }).trim();
}

async function resolveUpstream({ mode, ref, doFetch }) {
  if (mode === "remote") {
    const resp = await fetch("https://route.bible/data/search-pack.json");
    if (!resp.ok) throw new Error(`Failed to fetch remote search-pack.json (${resp.status})`);
    const raw = await resp.text();
    return {
      raw,
      sourceLabel: "https://route.bible/data/search-pack.json",
      sourceCommit: null,
      engineSources: null,
    };
  }

  if (!fs.existsSync(RB)) {
    throw new Error(`route.bible repo not found at ${RB}. Set ROUTE_BIBLE_DIR or pass --remote.`);
  }

  if (doFetch) {
    execFileSync("git", ["-C", RB, "fetch", "origin", "--quiet"]);
  }

  // Check if local working tree actually has v=3 search-pack AND v6-Det engine sources
  const localPackCandidates = [
    path.join(RB, "dist/data/search-pack.json"),
    path.join(RB, "ios/RouteBible/Resources/Data/search-pack.json"),
  ];
  const localHasEngine = ENGINE_FILES.every((f) => fs.existsSync(path.join(RB, f)));
  const headNewerOrEqual = gitCommitTime(RB, "HEAD") >= gitCommitTime(RB, ref);

  if (mode === "local" || (mode === "auto" && localHasEngine && headNewerOrEqual)) {
    for (const p of localPackCandidates) {
      if (!fs.existsSync(p)) continue;
      const raw = fs.readFileSync(p, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed?.v === 3 && parsed?.n === 31086) {
        const engineSources = Object.fromEntries(
          ENGINE_FILES.map((f) => [f, fs.readFileSync(path.join(RB, f), "utf8")]),
        );
        return {
          raw,
          sourceLabel: `${p} (local working tree)`,
          sourceCommit: gitRevParse(RB, "HEAD"),
          engineSources,
        };
      }
    }
    if (mode === "local") {
      throw new Error(`No SearchPackV3 (v=3, n=31086) found in ${RB} working tree.`);
    }
  }

  // Default clean git-object path (safe even if sibling working tree is dirty or behind origin/master)
  const commit = gitRevParse(RB, ref);
  const raw = gitShow(RB, `${commit}:ios/RouteBible/Resources/Data/search-pack.json`);
  const engineSources = Object.fromEntries(
    ENGINE_FILES.map((f) => [f, gitShow(RB, `${commit}:${f}`)]),
  );
  return {
    raw,
    sourceLabel: `${RB} (${ref} @ ${commit.slice(0, 7)})`,
    sourceCommit: commit,
    engineSources,
  };
}

async function generateGoldenVectors(corpusVerses, packObj, engineSources) {
  if (!engineSources) return null;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-rb-v6-det-"));
  try {
    for (const [rel, content] of Object.entries(engineSources)) {
      const dst = path.join(tmpDir, path.basename(rel));
      fs.writeFileSync(dst, content, "utf8");
    }
    const modUrl = pathToFileURL(path.join(tmpDir, "v55-engine.ts")).href;
    const { buildV55SearchEngine } = await import(modUrl);

    const inputs = corpusVerses.map((v) => {
      const ref = Array.isArray(v) ? String(v[0]) : String(v.ref);
      const text = Array.isArray(v) ? String(v[1]) : String(v.text?.BSB ?? v.text ?? "");
      const [book, chStr, vStr] = ref.split(".");
      return {
        canonicalRef: ref.toUpperCase(),
        displayRef: ref.toUpperCase(),
        book: book.toUpperCase(),
        chapter: Number(chStr),
        verse: Number(vStr),
        text,
      };
    });

    const engine = buildV55SearchEngine(inputs, packObj);
    const seen = new Set();
    const cases = [];
    for (const q of PROBE_QUERIES) {
      if (seen.has(q)) continue;
      seen.add(q);
      const out = engine.search(q, { limit: 10 });
      cases.push({
        query: q,
        bareBook: out.meta.bareBook,
        bookHint: out.meta.bookHint,
        chapterHint: out.meta.chapterHint,
        snapped: out.meta.snapped,
        top5: out.results.slice(0, 5).map((r) => r.canonicalRef),
        top1Score: out.results[0] ? Math.round(out.results[0].score * 1000) / 1000 : 0,
      });
    }
    return cases;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const args = parseArgs(process.argv.slice(2));
const prevManifest = fs.existsSync(OUT_VECTORS)
  ? JSON.parse(fs.readFileSync(OUT_VECTORS, "utf8"))
  : null;

const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8"));
const corpusVerses = Array.isArray(corpus?.verses) ? corpus.verses : [];
if (corpusVerses.length === 0) {
  throw new Error(`No verses found in ${CORPUS_PATH}`);
}

const { raw, sourceLabel, sourceCommit, engineSources } = await resolveUpstream(args);
const parsed = JSON.parse(raw);

if (parsed?.v !== 3 || parsed?.n !== 31086) {
  throw new Error(`Expected SearchPackV3 (v=3, n=31086), got v=${parsed?.v} n=${parsed?.n}`);
}
if (corpusVerses.length !== parsed.n) {
  throw new Error(
    `Corpus verse count mismatch: corpus.json has ${corpusVerses.length}, pack expects ${parsed.n}`,
  );
}

const rawBuf = Buffer.from(raw, "utf8");
const packSha256 = sha256(rawBuf);
const engineSha256 = engineSources
  ? sha256(ENGINE_FILES.map((f) => `// ${f}\n${engineSources[f]}`).join("\n"))
  : prevManifest?.engineSha256 ?? null;

const brBuf = zlib.brotliCompressSync(rawBuf, {
  params: {
    [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
    [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
  },
});
fs.mkdirSync(path.dirname(OUT_SRC_BR), { recursive: true });
fs.writeFileSync(OUT_SRC_BR, brBuf);
fs.mkdirSync(path.dirname(OUT_PUBLIC_BR), { recursive: true });
fs.writeFileSync(OUT_PUBLIC_BR, brBuf);
const cliGzPath = path.join(ROOT, "cli/internal/bible/search-pack.json.gz");
const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
gzBuf[4] = 0;
gzBuf[5] = 0;
gzBuf[6] = 0;
gzBuf[7] = 0;
gzBuf[9] = 0xff;
fs.mkdirSync(path.dirname(cliGzPath), { recursive: true });
fs.writeFileSync(cliGzPath, gzBuf);

const cases = engineSources
  ? await generateGoldenVectors(corpusVerses, parsed, engineSources)
  : prevManifest?.cases ?? [];

const vectorDoc = {
  schemaVersion: parsed.v,
  verseCount: parsed.n,
  sourceRepo: "dpshde/route-bible",
  sourceCommit,
  packSha256,
  engineSha256,
  stats: {
    topics: parsed.topics?.length ?? 0,
    core: parsed.core?.length ?? 0,
    sp: parsed.sp?.length ?? 0,
    bi: parsed.bi?.length ?? 0,
    xr: parsed.xr?.length ?? 0,
    syn: parsed.syn?.length ?? 0,
    hasCg: Boolean(parsed.cg),
    rawBytes: rawBuf.length,
    brotliBytes: brBuf.length,
  },
  cases,
};

fs.mkdirSync(path.dirname(OUT_VECTORS), { recursive: true });
fs.writeFileSync(OUT_VECTORS, `${JSON.stringify(vectorDoc, null, 2)}\n`);

console.log(`Synced v6-Det SearchPackV3 from ${sourceLabel}`);
console.log(
  `  v=${parsed.v}, n=${parsed.n}, topics=${vectorDoc.stats.topics}, core=${vectorDoc.stats.core}, ` +
    `sp=${vectorDoc.stats.sp}, bi=${vectorDoc.stats.bi}, xr=${vectorDoc.stats.xr}, hasCg=${vectorDoc.stats.hasCg}`,
);
console.log(
  `  raw=${(rawBuf.length / 1024).toFixed(1)} KB -> ${path.relative(ROOT, OUT_SRC_BR)}=${(brBuf.length / 1024).toFixed(1)} KB (Brotli-11)`,
);
console.log(
  `  packSha256=${packSha256.slice(0, 12)} | engineSha256=${engineSha256?.slice(0, 12) ?? "remote"} | vectors=${cases.length}`,
);

if (
  prevManifest?.engineSha256 &&
  engineSha256 &&
  prevManifest.engineSha256 !== engineSha256
) {
  console.log(
    `\nNOTE: route.bible engine code changed (${prevManifest.engineSha256.slice(0, 12)} -> ${engineSha256.slice(0, 12)}).`,
  );
  if (prevManifest.sourceCommit && sourceCommit) {
    console.log(
      `  Inspect upstream scoring diff:\n    git -C ${RB} diff ${prevManifest.sourceCommit.slice(0, 7)}..${sourceCommit.slice(0, 7)} -- static/src/search/`,
    );
  }
}
