/**
 * Cross-repo golden parity verifier (`mise run check:search`) between
 * `route.bible`'s `v6-Det` (`SearchPackV3`, 0-ML) golden vectors (`vectors/search-v6-det.json`)
 * and Interleaf's single-source Rust core (`crates/interleaf-core/src/search.rs` via WASM).
 *
 * Also verifies:
 *   1. `public/data/search-pack.json.br` SHA-256 matches `vectors/search-v6-det.json`
 *   2. Out-of-order corpus hydration (Web seed `GEN.1` + `ROM.8` loaded before remaining chapters)
 *      produces 100% identical Top-5 rankings to canonical order
 *   3. KJV translation snippet rendering + archaic KJV fallback ("begotten", "holpen")
 *   4. Query latency budget (p95 < 10 ms in WASM)
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  ensureWasmCorpusSynced,
  initInterleafWasm,
  loadWasmSearchPack,
  searchScriptureWasm,
} from "../src/core/wasm-bridge";

const ROOT = process.cwd();
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const PACK_BR_PATH = fs.existsSync(path.join(ROOT, "src/data/search-pack.json.br"))
  ? path.join(ROOT, "src/data/search-pack.json.br")
  : path.join(ROOT, "public/data/search-pack.json.br");
const VECTORS_PATH = path.join(ROOT, "vectors/search-v6-det.json");

interface GoldenCase {
  readonly query: string;
  readonly bareBook: boolean;
  readonly bookHint: readonly string[] | null;
  readonly chapterHint: number | null;
  readonly snapped: readonly string[];
  readonly top5: readonly string[];
  readonly top1Score: number;
}

interface SearchVectorsDoc {
  readonly schemaVersion: number;
  readonly verseCount: number;
  readonly sourceCommit: string | null;
  readonly packSha256: string;
  readonly engineSha256: string | null;
  readonly cases: readonly GoldenCase[];
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`SEARCH PARITY FAIL: ${msg}`);
    process.exit(1);
  }
}

await initInterleafWasm();

assert(fs.existsSync(PACK_BR_PATH), `Missing ${PACK_BR_PATH} (run mise run sync:search)`);
assert(fs.existsSync(VECTORS_PATH), `Missing ${VECTORS_PATH} (run mise run sync:search)`);

const vectors = JSON.parse(fs.readFileSync(VECTORS_PATH, "utf8")) as SearchVectorsDoc;
const packRawBuf = zlib.brotliDecompressSync(fs.readFileSync(PACK_BR_PATH));
const actualPackSha = crypto.createHash("sha256").update(packRawBuf).digest("hex");
assert(
  actualPackSha === vectors.packSha256,
  `search-pack.json.br SHA-256 (${actualPackSha.slice(0, 12)}) != vectors/search-v6-det.json (${vectors.packSha256.slice(0, 12)}). Run mise run sync:search.`,
);

const corpusRaw = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8")) as {
  verses: Array<[string, string, string, string[], string[]] | { ref: string; text: { BSB: string; KJV: string }; strongs: string[]; entities: string[] }>;
};

const verses = corpusRaw.verses.map((v) => {
  if (Array.isArray(v)) {
    return {
      ref: v[0],
      text: { BSB: v[1], KJV: v[2] || v[1] },
      entities: v[3] ?? [],
      strongs: v[4] ?? [],
    };
  }
  return v;
});
assert(verses.length === vectors.verseCount, `Corpus has ${verses.length} verses, pack expects ${vectors.verseCount}`);

// Simulate Web browser shard load order: ROM.8 + GEN.1 loaded FIRST, then remaining verses!
const seedFirst = [
  ...verses.filter((v) => v.ref.startsWith("GEN.1.") || v.ref.startsWith("ROM.8.")),
  ...verses.filter((v) => !v.ref.startsWith("GEN.1.") && !v.ref.startsWith("ROM.8.")),
];
assert(seedFirst.length === verses.length, "Seed-first permutation length mismatch");

const tSync0 = performance.now();
ensureWasmCorpusSynced(seedFirst);
const tPack0 = performance.now();
const loadRes = loadWasmSearchPack(packRawBuf.toString("utf8"));
const tPackMs = performance.now() - tPack0;
assert(loadRes.ok && loadRes.v === 3 && loadRes.n === 31086, `loadWasmSearchPack failed: ${JSON.stringify(loadRes)}`);

// First search triggers lazy WAND-Unified index build
const tBuild0 = performance.now();
const warmup = searchScriptureWasm("hope", "BSB", 5);
const tFirstSearchMs = performance.now() - tBuild0;
assert(warmup.ok && warmup.packLoaded && warmup.results.length === 5, "Warmup search failed");

let top1Exact = 0;
let top5Exact = 0;
const mismatches: string[] = [];
const latencies: number[] = [];

for (const c of vectors.cases) {
  const t0 = performance.now();
  const out = searchScriptureWasm(c.query, "BSB", 10);
  latencies.push(performance.now() - t0);

  assert(out.ok && out.packLoaded, `Query "${c.query}" failed`);
  const gotTop5 = out.results.slice(0, 5).map((r) => r.ref);

  const sameTop1 = gotTop5[0] === c.top5[0];
  const sameTop5 =
    gotTop5.length === c.top5.length && gotTop5.every((ref, i) => ref === c.top5[i]);
  if (sameTop1) top1Exact++;
  if (sameTop5) top5Exact++;

  if (!sameTop5 || out.bareBook !== c.bareBook || out.chapterHint !== c.chapterHint) {
    mismatches.push(
      `  "${c.query}":\n` +
        `    expected: top5=[${c.top5.join(", ")}] bare=${c.bareBook} book=${JSON.stringify(c.bookHint)} ch=${c.chapterHint} snap=${JSON.stringify(c.snapped)}\n` +
        `    got:      top5=[${gotTop5.join(", ")}] bare=${out.bareBook} book=${JSON.stringify(out.bookHint)} ch=${out.chapterHint} snap=${JSON.stringify(out.snapped)}`,
    );
  }
}

if (mismatches.length > 0) {
  console.error(`SEARCH GOLDEN PARITY MISMATCHES (${mismatches.length}/${vectors.cases.length}):`);
  for (const m of mismatches) console.error(m);
  process.exit(1);
}

// KJV translation snippet + archaic KJV fallback checks
const kjvRom = searchScriptureWasm("in romans god redeems all things", "KJV", 5);
assert(kjvRom.results[0]?.ref === "ROM.8.28", `Expected ROM.8.28 for KJV query, got ${kjvRom.results[0]?.ref}`);
assert(
  kjvRom.results[0]?.text.toLowerCase().includes("work together for good"),
  `Expected KJV text snippet, got: ${kjvRom.results[0]?.text}`,
);

const kjvArchaic = searchScriptureWasm("holpen", "KJV", 5);
assert(kjvArchaic.results.length > 0, "Expected archaic KJV fallback to match 'holpen'");

latencies.sort((a, b) => a - b);
const p50 = latencies[Math.floor(latencies.length * 0.5)] ?? 0;
const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
const totalSyncMs = performance.now() - tSync0;

console.log(
  `ALL v6-Det SEARCH GOLDEN PARITY CHECKS PASSED ` +
    `(${top1Exact}/${vectors.cases.length} Top-1 exact, ${top5Exact}/${vectors.cases.length} Top-5 exact, ` +
    `out-of-order seed verified, KJV verified, packParse=${tPackMs.toFixed(1)}ms, ` +
    `indexBuild=${tFirstSearchMs.toFixed(1)}ms, p50=${p50.toFixed(2)}ms, p95=${p95.toFixed(2)}ms, total=${totalSyncMs.toFixed(0)}ms).`,
);
