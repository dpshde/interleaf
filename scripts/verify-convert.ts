/**
 * Offline `convert_draft_blocks` accuracy, safety, and latency benchmark (`mise run check:convert`).
 *
 * Exercises Interleaf's single-source Rust converter (`crates/interleaf-core/src/convert.rs`)
 * compiled to WASM against the full 31,086-verse corpus (`src/data/corpus.json`) and real
 * `v6-Det` SearchPackV3 (`src/data/search-pack.json.br`) across realistic rough study notes:
 *   - Explicit/relative refs & typed cross-references
 *   - Unreferenced quotes & cross-translation paraphrases (BSB/ESV/NIV/KJV)
 *   - Chapter-scoped sermon outlines & live Preview sheet hints
 *   - Multi-verse paragraphs & dependent continuation preservation
 *   - Unpunctuated voice / e-ink run-on dumps with trailing errands
 *   - Inline allusion cross-references
 *   - Zero-false-positive noise traps (errands, vague devotionals, fragments)
 *   - Structural safety (lossless word retention, valid `.leaf`, strict `tool:convert` provenance)
 *
 * Pass `--report` for a detailed per-bucket scorecard and per-case diagnostics while tuning.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { formatDocument } from "../src/core/format";
import { parseDocument } from "../src/core/parser";
import {
  convertDraftBlocksWasm,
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
const VECTORS_PATH = path.join(ROOT, "vectors/convert-draft.json");
const REPORT_MODE = process.argv.includes("--report") || process.argv.includes("--verbose");

type RefExpectation = string | readonly string[];

interface XrefExpectation {
  readonly from: string;
  readonly to: string;
  readonly rel?: string;
  readonly bidirectional?: boolean;
}

interface ConvertVectorCase {
  readonly id: string;
  readonly bucket: string;
  readonly description: string;
  readonly source: string;
  readonly hint?: string;
  readonly translation?: string;
  readonly expectRefs?: readonly RefExpectation[];
  readonly expectXrefs?: readonly XrefExpectation[];
  readonly expectTags?: readonly string[];
  readonly expectRemainingCount?: number;
  readonly expectRemainingSubstrings?: readonly string[];
  readonly forbidInNotes?: readonly string[];
  readonly forbidAnyConversion?: boolean;
  readonly expectExactNoteCount?: number;
  readonly expectUnchanged?: boolean;
  readonly allowUnclosedError?: boolean;
  readonly preserveWords?: readonly string[];
}

interface ConvertVectorsDoc {
  readonly schemaVersion: number;
  readonly description: string;
  readonly budgets: {
    readonly maxNoiseFalsePositives: number;
    readonly maxErrandLeaks: number;
    readonly minRefRecall: number;
    readonly minXrefRecall: number;
    readonly maxP95Ms: number;
  };
  readonly cases: readonly ConvertVectorCase[];
}

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    console.error(`CONVERT BENCH FAIL: ${msg}`);
    process.exit(1);
  }
}

await initInterleafWasm();
assert(fs.existsSync(CORPUS_PATH), `Missing ${CORPUS_PATH}`);
assert(fs.existsSync(PACK_BR_PATH), `Missing ${PACK_BR_PATH} (run mise run sync:search)`);
assert(fs.existsSync(VECTORS_PATH), `Missing ${VECTORS_PATH}`);

const vectors = JSON.parse(fs.readFileSync(VECTORS_PATH, "utf8")) as ConvertVectorsDoc;
const packRawBuf = zlib.brotliDecompressSync(fs.readFileSync(PACK_BR_PATH));
const corpusRaw = JSON.parse(fs.readFileSync(CORPUS_PATH, "utf8")) as {
  verses: Array<
    | [string, string, string, string[], string[]]
    | { ref: string; text: { BSB: string; KJV: string }; strongs: string[]; entities: string[] }
  >;
};

const verses = corpusRaw.verses.map((v) =>
  Array.isArray(v)
    ? { ref: v[0], text: { BSB: v[1], KJV: v[2] || v[1] }, entities: v[3] ?? [], strongs: v[4] ?? [] }
    : v,
);

const tBoot0 = performance.now();
ensureWasmCorpusSynced(verses);
const packRes = loadWasmSearchPack(packRawBuf.toString("utf8"));
assert(packRes.ok && packRes.n === verses.length, `loadWasmSearchPack failed: ${JSON.stringify(packRes)}`);
// Warm lazy WAND index once so per-case timings measure steady-state interactive latency
const warmup = searchScriptureWasm("hope", "BSB", 5);
assert(warmup.ok && warmup.packLoaded, "Warmup search failed");
const bootMs = performance.now() - tBoot0;

interface BucketStats {
  cases: number;
  passed: number;
  refHits: number;
  refTotal: number;
  xrefHits: number;
  xrefTotal: number;
  noiseFalsePositives: number;
  errandLeaks: number;
  latencies: number[];
}

const bucketMap = new Map<string, BucketStats>();
const getBucket = (name: string): BucketStats => {
  let b = bucketMap.get(name);
  if (!b) {
    b = {
      cases: 0,
      passed: 0,
      refHits: 0,
      refTotal: 0,
      xrefHits: 0,
      xrefTotal: 0,
      noiseFalsePositives: 0,
      errandLeaks: 0,
      latencies: [],
    };
    bucketMap.set(name, b);
  }
  return b;
};

const allLatencies: number[] = [];
const hardFailures: string[] = [];
const caseReports: string[] = [];

let totalRefHits = 0;
let totalRefExpected = 0;
let totalXrefHits = 0;
let totalXrefExpected = 0;
let totalNoiseFalsePositives = 0;
let totalErrandLeaks = 0;

for (const c of vectors.cases) {
  const b = getBucket(c.bucket);
  b.cases++;

  const t0 = performance.now();
  const res = convertDraftBlocksWasm(c.source, {
    activeTranslation: c.translation ?? "BSB",
    today: "2026-12-21",
    hint: c.hint ?? "",
  });
  const dt = performance.now() - t0;
  b.latencies.push(dt);
  allLatencies.push(dt);

  const caseIssues: string[] = [];

  // 1. Parse validity & format idempotence on resulting document
  const parsed = parseDocument(res.source);
  const errors = parsed.diagnostics.filter((d) => d.severity === "error");
  if (c.allowUnclosedError) {
    if (!errors.every((d) => d.code === "E017")) {
      caseIssues.push(`unexpected parse errors: ${JSON.stringify(errors)}`);
    }
  } else if (errors.length > 0) {
    caseIssues.push(`parse errors after convert: ${JSON.stringify(errors)}`);
  }

  if (!c.allowUnclosedError) {
    const f1 = formatDocument(res.source);
    const f2 = formatDocument(f1);
    if (f1 !== f2) {
      caseIssues.push("formatDocument(res.source) is not idempotent");
    }
  }

  // 2. Analyze converted preview artifacts (only newly converted statements, excluding untouched existing blocks)
  const previewDoc = res.preview.trim() ? parseDocument(`by human:dylan\n\n${res.preview}\n`) : null;
  const convertedNotes = (previewDoc?.artifacts ?? []).filter((a) => a.kind === "note");
  const convertedXrefs = (previewDoc?.artifacts ?? []).filter((a) => a.kind === "xref");

  // Strict provenance invariant on every converted artifact
  for (const art of [...convertedNotes, ...convertedXrefs]) {
    if (art.blame.via !== "tool:convert" || art.blame.status !== "proposed") {
      caseIssues.push(
        `bad provenance on ${art.kind}: via=${String(art.blame.via)} status=${String(art.blame.status)}`,
      );
    }
  }

  // Extract remaining draft fence text from preview
  const remainingFenceLines: string[] = [];
  let inFence = false;
  let fenceLen = 0;
  for (const rawLine of res.preview.split("\n")) {
    const t = rawLine.trim();
    const colons = /^(:{3,})(.*)$/.exec(t);
    if (!inFence && colons && rawLine.length - rawLine.trimStart().length === 0) {
      inFence = true;
      fenceLen = colons[1].length;
      continue;
    }
    if (inFence && colons && colons[1].length >= fenceLen && colons[2].trim() === "") {
      inFence = false;
      fenceLen = 0;
      continue;
    }
    if (inFence) remainingFenceLines.push(rawLine);
  }
  const remainingText = remainingFenceLines.join("\n");
  const notesText = convertedNotes.map((n) => n.text).join("\n");

  // 3. Noise / unchanged invariants (HARD)
  if (c.forbidAnyConversion) {
    if (convertedNotes.length > 0 || convertedXrefs.length > 0 || res.convertedArtifacts > 0) {
      const fp = Math.max(1, convertedNotes.length + convertedXrefs.length);
      b.noiseFalsePositives += fp;
      totalNoiseFalsePositives += fp;
      caseIssues.push(
        `FALSE POSITIVE on noise trap: emitted ${convertedNotes.length} notes (${convertedNotes.map((n) => n.ref).join(", ")}) and ${convertedXrefs.length} xrefs`,
      );
    }
  }
  if (c.expectUnchanged && (res.changed || res.source !== c.source)) {
    caseIssues.push("expected source to remain unchanged");
  }

  // 4. Errand leak check (HARD)
  for (const forbidden of c.forbidInNotes ?? []) {
    if (notesText.toLowerCase().includes(forbidden.toLowerCase())) {
      b.errandLeaks++;
      totalErrandLeaks++;
      caseIssues.push(`ERRAND LEAK into note body: "${forbidden}" found in emitted notes`);
    }
  }

  // 5. Remaining fence checks
  if (c.expectRemainingCount !== undefined && res.remainingBlocks !== c.expectRemainingCount) {
    caseIssues.push(`remainingBlocks=${res.remainingBlocks}, expected ${c.expectRemainingCount}`);
  }
  for (const sub of c.expectRemainingSubstrings ?? []) {
    if (!remainingText.toLowerCase().includes(sub.toLowerCase())) {
      caseIssues.push(`expected remaining ::: fence to keep "${sub}"`);
    }
  }

  // 6. Exact note count check (when testing cohesion / anti-fragmentation)
  if (c.expectExactNoteCount !== undefined && convertedNotes.length !== c.expectExactNoteCount) {
    caseIssues.push(
      `convertedNotes=${convertedNotes.length}, expected ${c.expectExactNoteCount} (refs: ${convertedNotes.map((n) => n.ref).join(", ")})`,
    );
  }

  // 7. Ref recall
  const emittedNoteRefs = new Set(convertedNotes.map((n) => n.ref));
  const missingRefs: string[] = [];
  for (const exp of c.expectRefs ?? []) {
    totalRefExpected++;
    b.refTotal++;
    const options = Array.isArray(exp) ? exp : [exp];
    if (options.some((r) => emittedNoteRefs.has(r))) {
      totalRefHits++;
      b.refHits++;
    } else {
      missingRefs.push(options.join("|"));
    }
  }
  if (missingRefs.length > 0) {
    caseIssues.push(
      `missing refs [${missingRefs.join(", ")}] (emitted: [${Array.from(emittedNoteRefs).join(", ")}])`,
    );
  }

  // 8. Xref recall
  const missingXrefs: string[] = [];
  for (const exp of c.expectXrefs ?? []) {
    totalXrefExpected++;
    b.xrefTotal++;
    const ok = convertedXrefs.some(
      (x) =>
        x.from === exp.from &&
        x.to === exp.to &&
        (exp.rel === undefined || x.rel === exp.rel) &&
        (exp.bidirectional === undefined || x.bidirectional === exp.bidirectional),
    );
    if (ok) {
      totalXrefHits++;
      b.xrefHits++;
    } else {
      missingXrefs.push(`${exp.from} -> ${exp.to}${exp.rel ? ` (${exp.rel})` : ""}`);
    }
  }
  if (missingXrefs.length > 0) {
    caseIssues.push(
      `missing xrefs [${missingXrefs.join(", ")}] (emitted: ${JSON.stringify(convertedXrefs.map((x) => `${x.from} ${x.bidirectional ? "<->" : "->"} ${x.to} (${x.rel})`))})`,
    );
  }

  // 9. Expected tags
  for (const tag of c.expectTags ?? []) {
    const hasTag = convertedNotes.some((n) => n.tags.includes(tag));
    if (!hasTag) {
      caseIssues.push(`expected tag "${tag}" on converted notes`);
    }
  }

  // 10. Lossless word preservation invariant (HARD: never silently drop user words)
  const fullOutLower = res.source.toLowerCase();
  for (const w of c.preserveWords ?? []) {
    if (!fullOutLower.includes(w.toLowerCase())) {
      caseIssues.push(`DATA LOSS: word "${w}" missing from output document`);
    }
  }

  if (caseIssues.length === 0) {
    b.passed++;
  } else {
    hardFailures.push(`  [${c.bucket}] ${c.id}: ${caseIssues.join("; ")}`);
  }

  if (REPORT_MODE) {
    const status = caseIssues.length === 0 ? "PASS" : "FAIL";
    caseReports.push(
      `  ${status} | ${c.bucket.padEnd(17)} | ${c.id.padEnd(46)} | ${dt.toFixed(2).padStart(6)}ms | refs=[${Array.from(emittedNoteRefs).join(", ")}]${caseIssues.length > 0 ? `\n       -> ${caseIssues.join("\n       -> ")}` : ""}`,
    );
  }
}

allLatencies.sort((a, b) => a - b);
const p50 = allLatencies[Math.floor(allLatencies.length * 0.5)] ?? 0;
const p95 = allLatencies[Math.floor(allLatencies.length * 0.95)] ?? 0;
const refRecall = totalRefExpected > 0 ? totalRefHits / totalRefExpected : 1;
const xrefRecall = totalXrefExpected > 0 ? totalXrefHits / totalXrefExpected : 1;

if (REPORT_MODE) {
  console.log(`\nInterleaf Offline Convert Benchmark (${vectors.cases.length} cases, ${verses.length} verses, boot=${bootMs.toFixed(0)}ms)\n`);
  console.log("Bucket              | Pass    | Ref Recall   | Xref Recall | Noise FP | Leaks | p95");
  console.log("--------------------|---------|--------------|-------------|----------|-------|--------");
  for (const [name, b] of bucketMap.entries()) {
    const sorted = [...b.latencies].sort((x, y) => x - y);
    const bp95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const rr = b.refTotal > 0 ? `${b.refHits}/${b.refTotal} (${((b.refHits / b.refTotal) * 100).toFixed(0)}%)` : "—";
    const xr = b.xrefTotal > 0 ? `${b.xrefHits}/${b.xrefTotal}` : "—";
    console.log(
      `${name.padEnd(19)} | ${`${b.passed}/${b.cases}`.padEnd(7)} | ${rr.padEnd(12)} | ${xr.padEnd(11)} | ${String(b.noiseFalsePositives).padEnd(8)} | ${String(b.errandLeaks).padEnd(5)} | ${bp95.toFixed(2)}ms`,
    );
  }
  console.log("\nPer-case details:");
  for (const line of caseReports) console.log(line);
  console.log("");
}

const budgetFailures: string[] = [];
if (totalNoiseFalsePositives > vectors.budgets.maxNoiseFalsePositives) {
  budgetFailures.push(
    `noiseFalsePositives=${totalNoiseFalsePositives} > budget ${vectors.budgets.maxNoiseFalsePositives}`,
  );
}
if (totalErrandLeaks > vectors.budgets.maxErrandLeaks) {
  budgetFailures.push(`errandLeaks=${totalErrandLeaks} > budget ${vectors.budgets.maxErrandLeaks}`);
}
if (refRecall < vectors.budgets.minRefRecall) {
  budgetFailures.push(
    `refRecall=${(refRecall * 100).toFixed(1)}% (${totalRefHits}/${totalRefExpected}) < budget ${(vectors.budgets.minRefRecall * 100).toFixed(0)}%`,
  );
}
if (xrefRecall < vectors.budgets.minXrefRecall) {
  budgetFailures.push(
    `xrefRecall=${(xrefRecall * 100).toFixed(1)}% (${totalXrefHits}/${totalXrefExpected}) < budget ${(vectors.budgets.minXrefRecall * 100).toFixed(0)}%`,
  );
}
if (p95 > vectors.budgets.maxP95Ms) {
  budgetFailures.push(`p95=${p95.toFixed(2)}ms > budget ${vectors.budgets.maxP95Ms}ms`);
}

if (hardFailures.length > 0 || budgetFailures.length > 0) {
  console.error(
    `CONVERT BENCHMARK FAILED (${vectors.cases.length - hardFailures.length}/${vectors.cases.length} cases passed, ` +
      `refs=${totalRefHits}/${totalRefExpected} ${(refRecall * 100).toFixed(1)}%, ` +
      `xrefs=${totalXrefHits}/${totalXrefExpected} ${(xrefRecall * 100).toFixed(1)}%, ` +
      `noiseFP=${totalNoiseFalsePositives}, errandLeaks=${totalErrandLeaks}, p50=${p50.toFixed(2)}ms, p95=${p95.toFixed(2)}ms):`,
  );
  for (const f of budgetFailures) console.error(`  BUDGET: ${f}`);
  for (const f of hardFailures) console.error(f);
  process.exit(1);
}

console.log(
  `ALL OFFLINE CONVERT BENCHMARK CHECKS PASSED ` +
    `(${vectors.cases.length}/${vectors.cases.length} cases, ` +
    `refs=${totalRefHits}/${totalRefExpected} ${(refRecall * 100).toFixed(1)}%, ` +
    `xrefs=${totalXrefHits}/${totalXrefExpected} ${(xrefRecall * 100).toFixed(1)}%, ` +
    `noiseFP=${totalNoiseFalsePositives}, errandLeaks=${totalErrandLeaks}, ` +
    `p50=${p50.toFixed(2)}ms, p95=${p95.toFixed(2)}ms, boot=${bootMs.toFixed(0)}ms).`,
);
