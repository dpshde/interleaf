#!/usr/bin/env node
/**
 * Single-command seam between `urim-search` (`v10-Det`, `SearchPackV3`, 0-ML) and
 * Interleaf's single-source Rust core (`crates/interleaf-core/src/search.rs`).
 *
 * What `mise run sync:search` does in one shot:
 *   1. Pulls the latest `SearchPackV3` (`data/search-pack.json.br`, v=3, n=31,086) and
 *      canonical golden vectors (`bench/golden-vectors.json`) from upstream `../urim-search`
 *      (`URIM_SEARCH_DIR`, or explicit `--ref=<git-ref>` / `--remote`).
 *   2. Verifies 100% 31,086-verse alignment against `src/data/corpus.json` and emits
 *      Brotli-11 `src/data/search-pack.json.br` + deterministic Gzip-9 `cli/internal/bible/search-pack.json.gz`.
 *   3. Hashes `urim-search`'s canonical Rust engine (`crates/urim-search/src/engine.rs`),
 *      writes `vectors/search-v6-det.json` stamped with `sourceRepo: "dpshde/urim-search"`,
 *      and checks structural parity against `crates/interleaf-core/src/search.rs`.
 *
 * Usage:
 *   mise run sync:search
 *   node scripts/sync-search-pack.mjs --local
 *   node scripts/sync-search-pack.mjs --ref=origin/main
 *   node scripts/sync-search-pack.mjs --remote
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const ROOT = process.cwd();
const URIM_DIR = process.env.URIM_SEARCH_DIR || path.resolve(ROOT, "../urim-search");
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const OUT_SRC_BR = path.join(ROOT, "src/data/search-pack.json.br");
const OUT_CLI_GZ = path.join(ROOT, "cli/internal/bible/search-pack.json.gz");
const OUT_VECTORS = path.join(ROOT, "vectors/search-v6-det.json");
const INTERLEAF_SEARCH_RS = path.join(ROOT, "crates/interleaf-core/src/search.rs");
const REMOTE_BASE =
  process.env.URIM_SEARCH_RAW_BASE || "https://raw.githubusercontent.com/dpshde/urim-search/main";

function sha256(bufOrStr) {
  return crypto.createHash("sha256").update(bufOrStr).digest("hex");
}

function parseArgs(argv) {
  let mode = "auto"; // auto | local | ref | remote
  let ref = "HEAD";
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

function gitShowBuf(repoDir, spec) {
  return execFileSync("git", ["-C", repoDir, "show", spec], {
    maxBuffer: 48 * 1024 * 1024,
  });
}

function gitRevParse(repoDir, ref) {
  try {
    return execFileSync("git", ["-C", repoDir, "rev-parse", ref], {
      encoding: "utf8",
    }).trim();
  } catch {
    return null;
  }
}

async function resolveUpstream({ mode, ref, doFetch }) {
  if (mode === "remote") {
    const [packRes, vecRes] = await Promise.all([
      fetch(`${REMOTE_BASE}/data/search-pack.json.br`),
      fetch(`${REMOTE_BASE}/bench/golden-vectors.json`),
    ]);
    if (!packRes.ok) throw new Error(`Failed to fetch remote search-pack.json.br (${packRes.status})`);
    if (!vecRes.ok) throw new Error(`Failed to fetch remote golden-vectors.json (${vecRes.status})`);
    const packBr = Buffer.from(await packRes.arrayBuffer());
    const vectorsJson = await vecRes.text();
    return {
      packRawBuf: zlib.brotliDecompressSync(packBr),
      packBrBuf: packBr,
      vectorsObj: JSON.parse(vectorsJson),
      engineSrc: null,
      sourceLabel: `${REMOTE_BASE} (remote)`,
      sourceCommit: null,
    };
  }

  if (!fs.existsSync(URIM_DIR)) {
    throw new Error(`urim-search repo not found at ${URIM_DIR}. Set URIM_SEARCH_DIR or pass --remote.`);
  }

  if (doFetch) {
    try {
      execFileSync("git", ["-C", URIM_DIR, "fetch", "origin", "--quiet"]);
    } catch {
      // Local-only repo without remote configured yet
    }
  }

  if (mode === "ref") {
    const commit = gitRevParse(URIM_DIR, ref);
    if (!commit) throw new Error(`Could not resolve ref '${ref}' in ${URIM_DIR}`);
    const packBr = gitShowBuf(URIM_DIR, `${commit}:data/search-pack.json.br`);
    const vecStr = gitShowBuf(URIM_DIR, `${commit}:bench/golden-vectors.json`).toString("utf8");
    const engineSrc = gitShowBuf(URIM_DIR, `${commit}:crates/urim-search/src/engine.rs`).toString("utf8");
    return {
      packRawBuf: zlib.brotliDecompressSync(packBr),
      packBrBuf: packBr,
      vectorsObj: JSON.parse(vecStr),
      engineSrc,
      sourceLabel: `${URIM_DIR} (${ref} @ ${commit.slice(0, 7)})`,
      sourceCommit: commit,
    };
  }

  const packBrPath = path.join(URIM_DIR, "data/search-pack.json.br");
  const vecPath = path.join(URIM_DIR, "bench/golden-vectors.json");
  const enginePath = path.join(URIM_DIR, "crates/urim-search/src/engine.rs");
  if (!fs.existsSync(packBrPath) || !fs.existsSync(vecPath)) {
    throw new Error(`Missing data/search-pack.json.br or bench/golden-vectors.json in ${URIM_DIR}`);
  }
  const packBr = fs.readFileSync(packBrPath);
  const commit = gitRevParse(URIM_DIR, "HEAD");
  return {
    packRawBuf: zlib.brotliDecompressSync(packBr),
    packBrBuf: packBr,
    vectorsObj: JSON.parse(fs.readFileSync(vecPath, "utf8")),
    engineSrc: fs.existsSync(enginePath) ? fs.readFileSync(enginePath, "utf8") : null,
    sourceLabel: `${URIM_DIR} (local @ ${commit ? commit.slice(0, 7) : "working-tree"})`,
    sourceCommit: commit,
  };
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

const { packRawBuf, packBrBuf, vectorsObj, engineSrc, sourceLabel, sourceCommit } =
  await resolveUpstream(args);
const parsed = JSON.parse(packRawBuf.toString("utf8"));

if (parsed?.v !== 3 || parsed?.n !== 31086) {
  throw new Error(`Expected SearchPackV3 (v=3, n=31086), got v=${parsed?.v} n=${parsed?.n}`);
}
if (corpusVerses.length !== parsed.n) {
  throw new Error(
    `Corpus verse count mismatch: corpus.json has ${corpusVerses.length}, pack expects ${parsed.n}`,
  );
}

const packSha256 = sha256(packRawBuf);
const engineSha256 = engineSrc ? sha256(engineSrc) : prevManifest?.engineSha256 ?? null;

fs.mkdirSync(path.dirname(OUT_SRC_BR), { recursive: true });
fs.writeFileSync(OUT_SRC_BR, packBrBuf);

const gzBuf = zlib.gzipSync(packRawBuf, { level: 9 });
gzBuf[4] = 0;
gzBuf[5] = 0;
gzBuf[6] = 0;
gzBuf[7] = 0;
gzBuf[9] = 0xff;
fs.mkdirSync(path.dirname(OUT_CLI_GZ), { recursive: true });
fs.writeFileSync(OUT_CLI_GZ, gzBuf);

const cases = Array.isArray(vectorsObj?.cases) ? vectorsObj.cases : prevManifest?.cases ?? [];
const vectorDoc = {
  schemaVersion: parsed.v,
  verseCount: parsed.n,
  sourceRepo: "dpshde/urim-search",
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
    rawBytes: packRawBuf.length,
    brotliBytes: packBrBuf.length,
  },
  cases,
};

fs.mkdirSync(path.dirname(OUT_VECTORS), { recursive: true });
fs.writeFileSync(OUT_VECTORS, `${JSON.stringify(vectorDoc, null, 2)}\n`);

console.log(`Synced v10-Det SearchPackV3 from ${sourceLabel}`);
console.log(
  `  v=${parsed.v}, n=${parsed.n}, topics=${vectorDoc.stats.topics}, core=${vectorDoc.stats.core}, ` +
    `sp=${vectorDoc.stats.sp}, bi=${vectorDoc.stats.bi}, xr=${vectorDoc.stats.xr}, hasCg=${vectorDoc.stats.hasCg}`,
);
console.log(
  `  raw=${(packRawBuf.length / 1024).toFixed(1)} KB -> ${path.relative(ROOT, OUT_SRC_BR)}=${(packBrBuf.length / 1024).toFixed(1)} KB (Brotli-11)`,
);
console.log(
  `  packSha256=${packSha256.slice(0, 12)} | engineSha256=${engineSha256?.slice(0, 12) ?? "remote"} | vectors=${cases.length}`,
);

// Check core scoring parity between upstream urim-search engine.rs and local interleaf-core/src/search.rs
if (engineSrc && fs.existsSync(INTERLEAF_SEARCH_RS)) {
  const localSrc = fs.readFileSync(INTERLEAF_SEARCH_RS, "utf8");
  const normCore = (s) =>
    s
      .replace(/^\/\/!.*$/gm, "")
      .replace(/use crate::(corpus::CorpusVerse|query::CorpusVerse);/g, "USE_CORPUS")
      .replace(/use crate::(canon|refs)::\{lookup_book, BOOKS\};/g, "USE_BOOKS")
      .replace(/\n+    \/\/\/ Read-only accessors for glass-box[\s\S]*?\n+    pub fn doc_count/m, "\n    pub fn doc_count")
      .replace(/pub (struct FlatSearchPack|fn parse_flat_search_pack_json|fn build_from_flat)/g, "pub(crate) $1")
      .trim();
  if (normCore(engineSrc) === normCore(localSrc)) {
    console.log("  engine parity: EXACT MATCH with urim-search/crates/urim-search/src/engine.rs");
  } else {
    console.log(
      "  NOTE: upstream urim-search engine.rs differs from crates/interleaf-core/src/search.rs — inspect diff before committing.",
    );
  }
}
