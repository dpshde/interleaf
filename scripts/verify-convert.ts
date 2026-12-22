/**
 * Offline `convert_draft_blocks` accuracy, geometry, safety, and latency benchmark (`mise run check:convert`).
 *
 * Exercises Interleaf's single-source Rust converter (`crates/interleaf-core/src/convert.rs`)
 * compiled to WASM against the full 31,086-verse corpus (`src/data/corpus.json`) and real
 * `v6-Det` SearchPackV3 (`src/data/search-pack.json.br`) across realistic rough study notes:
 *   - Explicit/relative refs & typed cross-references
 *   - Indented `  :::` block-owned drafts (cross-passage `xref ->`, commentary `note:`, `keepProse`)
 *   - Standalone bare quotes & cross-translation paraphrases (`mark` / connected `xref ->`)
 *   - Chapter-scoped sermon outlines & live Preview sheet hints
 *   - Multi-verse reflections (`note:` + `xref <->`) & dependent continuation preservation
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
  extractSpansWasm,
  initInterleafWasm,
  loadWasmExtractPackBytes,
  loadWasmSearchPack,
  planCaptureWasm,
  searchScriptureWasm,
} from "../src/core/wasm-bridge";

const ROOT = process.cwd();
const CORPUS_PATH = path.join(ROOT, "src/data/corpus.json");
const PACK_BR_PATH = fs.existsSync(path.join(ROOT, "src/data/search-pack.json.br"))
  ? path.join(ROOT, "src/data/search-pack.json.br")
  : path.join(ROOT, "public/data/search-pack.json.br");
const EXTRACT_PACK_BR_PATH = fs.existsSync(path.join(ROOT, "src/data/extract-pack.json.br"))
  ? path.join(ROOT, "src/data/extract-pack.json.br")
  : path.join(ROOT, "public/data/extract-pack.json.br");
const EXTRACT_VECTORS_PATH = path.join(ROOT, "vectors/extract-v1.json");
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
  readonly keepProse?: boolean;
  readonly translation?: string;
  /** Expected refs emitted as note, mark, or xref source/target. */
  readonly expectRefs?: readonly RefExpectation[];
  /** Expected refs emitted specifically as `note:` artifacts. */
  readonly expectNoteRefs?: readonly RefExpectation[];
  /** Expected refs emitted specifically as `mark` artifacts. */
  readonly expectMarks?: readonly RefExpectation[];
  readonly expectXrefs?: readonly XrefExpectation[];
  readonly expectTags?: readonly string[];
  readonly expectRemainingCount?: number;
  readonly expectRemainingSubstrings?: readonly string[];
  readonly forbidInNotes?: readonly string[];
  readonly forbidNoteRefs?: readonly string[];
  readonly forbidAnyConversion?: boolean;
  readonly expectExactNoteCount?: number;
  readonly expectHasElidedProse?: boolean;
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
  const cpu0 = process.cpuUsage();
  const res = convertDraftBlocksWasm(c.source, {
    activeTranslation: c.translation ?? "BSB",
    today: "2026-12-21",
    hint: c.hint ?? "",
    keepProse: Boolean(c.keepProse),
  });
  const cpuDelta = process.cpuUsage(cpu0);
  const wallMs = performance.now() - t0;
  const cpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
  // Single-threaded synchronous WASM: min(wall, cpu) measures real execution cost without
  // false-failing when a parallel 2-vCPU CI runner preempts the process during rustc/esbuild.
  const dt = Math.min(wallMs, cpuMs);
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

  // 2. Analyze converted preview artifacts (only newly converted statements)
  const previewDoc = res.preview.trim() ? parseDocument(`by human:dylan\n\n${res.preview}\n`) : null;
  const convertedMarks = (previewDoc?.artifacts ?? []).filter((a) => a.kind === "mark");
  const convertedNotes = (previewDoc?.artifacts ?? []).filter((a) => a.kind === "note");
  const convertedXrefs = (previewDoc?.artifacts ?? []).filter((a) => a.kind === "xref");

  // Strict provenance invariant on every converted artifact (mark, note, xref)
  for (const art of [...convertedMarks, ...convertedNotes, ...convertedXrefs]) {
    if (art.blame.via !== "tool:convert" || art.blame.status !== "proposed") {
      caseIssues.push(
        `bad provenance on ${art.kind}: via=${String(art.blame.via)} status=${String(art.blame.status)}`,
      );
    }
  }

  // Extract remaining draft fence text from preview (handles both col-0 and indented fences)
  const remainingFenceLines: string[] = [];
  let inFence = false;
  let fenceLen = 0;
  for (const rawLine of res.preview.split("\n")) {
    const t = rawLine.trim();
    const colons = /^(:{3,})(.*)$/.exec(t);
    if (!inFence && colons) {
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
    const emittedTotal = convertedMarks.length + convertedNotes.length + convertedXrefs.length;
    if (emittedTotal > 0 || res.convertedArtifacts > 0) {
      const fp = Math.max(1, emittedTotal);
      b.noiseFalsePositives += fp;
      totalNoiseFalsePositives += fp;
      caseIssues.push(
        `FALSE POSITIVE on noise trap: emitted ${convertedMarks.length} marks, ${convertedNotes.length} notes, ${convertedXrefs.length} xrefs`,
      );
    }
  }
  if (c.expectUnchanged && (res.changed || res.source !== c.source)) {
    caseIssues.push("expected source to remain unchanged");
  }
  if (c.expectHasElidedProse !== undefined && res.hasElidedProse !== c.expectHasElidedProse) {
    caseIssues.push(`hasElidedProse=${res.hasElidedProse}, expected ${c.expectHasElidedProse}`);
  }

  // 4. Errand leak & forbidden parroted-note checks (HARD)
  for (const forbidden of c.forbidInNotes ?? []) {
    if (notesText.toLowerCase().includes(forbidden.toLowerCase())) {
      b.errandLeaks++;
      totalErrandLeaks++;
      caseIssues.push(`ERRAND LEAK into note body: "${forbidden}" found in emitted notes`);
    }
  }
  const emittedNoteRefs = new Set(convertedNotes.map((n) => n.ref));
  for (const fnr of c.forbidNoteRefs ?? []) {
    if (emittedNoteRefs.has(fnr)) {
      caseIssues.push(`FORBIDDEN parroted note emitted on ${fnr}`);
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

  // 6. Exact note count check
  if (c.expectExactNoteCount !== undefined && convertedNotes.length !== c.expectExactNoteCount) {
    caseIssues.push(
      `convertedNotes=${convertedNotes.length}, expected ${c.expectExactNoteCount} (refs: ${convertedNotes.map((n) => n.ref).join(", ")})`,
    );
  }

  // 7. Ref recall (across marks, notes, and xrefs — plus strict kind checks when specified)
  const emittedMarkRefs = new Set(convertedMarks.map((m) => m.ref));
  const emittedAnyRefs = new Set<string>([
    ...emittedMarkRefs,
    ...emittedNoteRefs,
    ...convertedXrefs.flatMap((x) => [x.from, x.to]),
  ]);

  const checkRefList = (expected: readonly RefExpectation[] | undefined, pool: ReadonlySet<string>, kindLabel: string) => {
    const missing: string[] = [];
    for (const exp of expected ?? []) {
      totalRefExpected++;
      b.refTotal++;
      const options = Array.isArray(exp) ? exp : [exp];
      if (options.some((r) => pool.has(r))) {
        totalRefHits++;
        b.refHits++;
      } else {
        missing.push(options.join("|"));
      }
    }
    if (missing.length > 0) {
      caseIssues.push(`missing ${kindLabel} [${missing.join(", ")}] (got: [${Array.from(pool).join(", ")}])`);
    }
  };
  checkRefList(c.expectRefs, emittedAnyRefs, "refs");
  checkRefList(c.expectNoteRefs, emittedNoteRefs, "note refs");
  checkRefList(c.expectMarks, emittedMarkRefs, "mark refs");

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
      missingXrefs.push(`${exp.from} ${exp.bidirectional ? "<->" : "->"} ${exp.to}${exp.rel ? ` (${exp.rel})` : ""}`);
    }
  }
  if (missingXrefs.length > 0) {
    caseIssues.push(
      `missing xrefs [${missingXrefs.join(", ")}] (emitted: ${JSON.stringify(convertedXrefs.map((x) => `${x.from} ${x.bidirectional ? "<->" : "->"} ${x.to} (${x.rel})`))})`,
    );
  }

  // 9. Expected tags (across emitted notes and marks)
  for (const tag of c.expectTags ?? []) {
    const hasTag = [...convertedNotes, ...convertedMarks].some((a) => a.tags.includes(tag));
    if (!hasTag) {
      caseIssues.push(`expected tag "${tag}" on converted artifacts`);
    }
  }

  // 10. Lossless word preservation invariant (checked on non-elided prose or `keepProse: true` cases)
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
    const summaryKinds: string[] = [];
    if (emittedMarkRefs.size > 0) summaryKinds.push(`marks=[${Array.from(emittedMarkRefs).join(", ")}]`);
    if (emittedNoteRefs.size > 0) summaryKinds.push(`notes=[${Array.from(emittedNoteRefs).join(", ")}]`);
    if (convertedXrefs.length > 0) {
      summaryKinds.push(
        `xrefs=[${convertedXrefs.map((x) => `${x.from}${x.bidirectional ? "<->" : "->"}${x.to}`).join(", ")}]`,
      );
    }
    caseReports.push(
      `  ${status} | ${c.bucket.padEnd(17)} | ${c.id.padEnd(46)} | ${dt.toFixed(2).padStart(6)}ms | ${summaryKinds.join(" ") || "unmatched"}${caseIssues.length > 0 ? `\n       -> ${caseIssues.join("\n       -> ")}` : ""}`,
    );
  }
}

allLatencies.sort((a, b) => a - b);
const p50 = allLatencies[Math.floor(allLatencies.length * 0.5)] ?? 0;
const p95 = allLatencies[Math.floor(allLatencies.length * 0.95)] ?? 0;
const refRecall = totalRefExpected > 0 ? totalRefHits / totalRefExpected : 1;
const xrefRecall = totalXrefExpected > 0 ? totalXrefHits / totalXrefExpected : 1;

if (REPORT_MODE) {
  console.log(
    `\nInterleaf Offline Convert Benchmark (${vectors.cases.length} cases, ${verses.length} verses, boot=${bootMs.toFixed(0)}ms)\n`,
  );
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

// Phase 2: Load `il-bert-q8-v1` pure-Rust int8 extraction pack (when present), verify
// `vectors/extract-v1.json` parity, confirm 0 regressions on all 38 baseline cases, and
// assert real-world unmarked inline paraphrase, unpunctuated border, date, & clutter filtering.
if (fs.existsSync(EXTRACT_PACK_BR_PATH) && fs.existsSync(EXTRACT_VECTORS_PATH)) {
  const extRaw = zlib.brotliDecompressSync(fs.readFileSync(EXTRACT_PACK_BR_PATH));
  const tExt0 = performance.now();
  const extMeta = loadWasmExtractPackBytes(new Uint8Array(extRaw));
  assert(extMeta.ok && extMeta.v === 1 && extMeta.vocab === 16384, `loadWasmExtractPackBytes failed: ${JSON.stringify(extMeta)}`);
  const extLoadMs = performance.now() - tExt0;

  const extGolden = JSON.parse(fs.readFileSync(EXTRACT_VECTORS_PATH, "utf8")) as {
    cases: Array<{ text: string; wordCount: number; roles: number[]; borders: number[] }>;
  };
  for (const gc of extGolden.cases) {
    const out = extractSpansWasm(gc.text);
    assert(out.ok && out.wordCount === gc.wordCount, `extractSpansWasm wordCount mismatch on ${gc.text.slice(0, 40)}`);
    for (const sp of out.spans) {
      const slice = Buffer.from(gc.text, "utf8").subarray(sp.byteStart, sp.byteEnd).toString("utf8");
      assert(slice === sp.text, `0-byte mutation violation: "${slice}" !== "${sp.text}"`);
    }
  }

  // Zero regressions across all 38 baseline cases with extract pack loaded
  for (const c of vectors.cases) {
    const res = convertDraftBlocksWasm(c.source, {
      activeTranslation: c.translation ?? "BSB",
      today: "2026-12-20",
      hint: c.hint ?? "",
      keepProse: Boolean(c.keepProse),
    });
    const parsedOut = parseDocument(res.source);
    if (!c.allowUnclosedError) {
      const errs = parsedOut.diagnostics.filter((d) => d.severity === "error");
      assert(errs.length === 0, `[ml-mode] ${c.id} emitted parse errors: ${errs.map((e) => e.message).join("; ")}`);
    }
    if (c.forbidAnyConversion) {
      assert(!res.changed, `[ml-mode] ${c.id} noise trap leaked conversion`);
    }
    const lowerOut = res.source.toLowerCase();
    for (const w of c.preserveWords ?? []) {
      assert(lowerOut.includes(w.toLowerCase()), `[ml-mode] ${c.id} dropped word "${w}"`);
    }
  }

  // Dedicated real-world il-bert-q8-v1 acceptance suite
  const mlSuite: Array<{
    id: string;
    source: string;
    check: (
      preview: string,
      full: string,
      links: ReadonlyArray<{ fromRef: string; toRef: string; rel: string; paraphrase: string }>,
    ) => void;
  }> = [
    {
      id: "rom8_with_errand_and_remarkable_signature",
      source: "by human:dylan\n\n:::\nRomans 8:1\nForensic acquittal: no condemnation in Christ Jesus.\ncf. John 3:18\n\nBuy coffee filters after church\n\nSent from my reMarkable\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        const xrefs = doc.artifacts.filter((a) => a.kind === "xref");
        assert(notes.length === 1 && notes[0].ref === "ROM.8.1", `Expected 1 ROM.8.1 note, got ${notes.length}`);
        assert(!notes[0].text.toLowerCase().includes("coffee") && !notes[0].text.toLowerCase().includes("remarkable"), "Errand/signature leaked into ROM.8.1 note");
        assert(xrefs.some((x) => x.from === "ROM.8.1" && x.to === "JHN.3.18"), `Missing ROM.8.1 -> JHN.3.18 xref (got ${JSON.stringify(xrefs)})`);
      },
    },
    {
      id: "rom8_without_blank_lines_errand_and_signature",
      source: "by human:dylan\n\n:::\nRomans 8:1\nForensic acquittal: no condemnation in Christ Jesus.\nBuy coffee filters after church\nSent from my reMarkable\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        assert(notes.length === 1 && notes[0].ref === "ROM.8.1", `Expected 1 ROM.8.1 note, got ${notes.length}`);
        assert(!notes[0].text.toLowerCase().includes("coffee") && !notes[0].text.toLowerCase().includes("remarkable"), "Errand/signature leaked without blank lines");
      },
    },
    {
      id: "unpunctuated_rom12_inline_allusion_1jn2",
      source: "by human:dylan\n\n:::\nRomans 12:2\nRenewal of the mind resists cultural pressure do not love the world or anything in the world\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        const xrefs = doc.artifacts.filter((a) => a.kind === "xref");
        assert(
          notes.some((n) => n.ref === "ROM.12.2" && n.text.includes("Renewal of the mind resists cultural pressure")),
          `Expected verbatim ROM.12.2 note, got ${JSON.stringify(notes)}`,
        );
        assert(
          xrefs.some((x) => x.from === "ROM.12.2" && x.to === "1JN.2.15"),
          `Expected ROM.12.2 -> 1JN.2.15 xref, got ${JSON.stringify(xrefs)}`,
        );
      },
    },
    {
      id: "hard_wrap_ocr_note_and_clutter",
      source: "by human:dylan\n\n:::\nMicah 6:8\nJustice, mercy, and humble walking\nreplace hollow ritual sacrifices.\nScan from Apple Notes\nPick up dry cleaning at 4pm\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        assert(doc.diagnostics.every((d) => d.severity !== "error"), `Hard-wrapped note emitted parse errors: ${JSON.stringify(doc.diagnostics)}`);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        assert(notes.length === 1 && notes[0].ref === "MIC.6.8", `Expected 1 MIC.6.8 note, got ${JSON.stringify(notes)}`);
        assert(notes[0].text.includes("replace hollow ritual sacrifices."), "Hard-wrapped second line lost");
        assert(!notes[0].text.toLowerCase().includes("apple notes") && !notes[0].text.toLowerCase().includes("dry cleaning"), "OCR scan/errand clutter leaked");
      },
    },
    {
      id: "casual_first_person_reflections_never_dropped",
      source: "by human:dylan\n\n:::\n1 Kings 19:5-7\nHonestly love that God's first prescription for burned-out Elijah isn't a lecture — it's bread, water, and a nap.\n\nGalatians 6:9\nSometimes doing the right thing feels completely invisible for months — easy to get cynical and tap out early.\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        assert(notes.some((n) => n.ref === "1KI.19.5-7" && n.text.includes("bread, water, and a nap")), `Dropped casual 1KI.19.5-7 note: ${JSON.stringify(notes)}`);
        assert(notes.some((n) => n.ref === "GAL.6.9" && n.text.includes("tap out early")), `Dropped casual GAL.6.9 note: ${JSON.stringify(notes)}`);
      },
    },
    {
      id: "forwarded_email_rfc_date_and_clutter",
      source: "by human:dylan\n\n:::\nFrom: Rachel <rachel@example.com>\nDate: Sun, 06 Sep 2026 11:20:00 -0400\nSubject: Morning sermon thoughts\n\nColossians 3:1-3\nEthics flows from hidden union with the risen Christ, never from willpower alone.\n\nText Ben about borrowing his pressure washer\nSent from Proton Mail\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        assert(notes.length === 1 && notes[0].ref === "COL.3.1-3", `Expected 1 COL.3.1-3 note, got ${JSON.stringify(notes)}`);
        assert(full.includes("date 2026-09-06"), `Expected RFC-2822 extracted date 2026-09-06 in:\n${full}`);
        assert(!notes[0].text.toLowerCase().includes("pressure washer") && !notes[0].text.toLowerCase().includes("proton mail"), "Email errand/signature leaked");
      },
    },
    {
      id: "zero_mutation_markdown_commentary",
      source: "by human:dylan\n\n:::\nRomans 3:24\n**Justification** != _sanctification_: declared righteous freely by grace through redemption in Christ.\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        assert(
          notes.some((n) => n.ref === "ROM.3.24" && n.text.includes("**Justification** != _sanctification_: declared righteous freely by grace through redemption in Christ.")),
          `Markdown commentary mutated or elided: ${JSON.stringify(notes)}`,
        );
      },
    },
    {
      id: "ref_prefix_plus_bare_paraphrase_as_xref",
      source: "by human:dylan\n\n:::\nRom 8:1 - No condemnation is a legal verdict.\n- he made him who knew no sin to be sin for us\n:::\n",
      check: (preview, full, links) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        const xrefs = doc.artifacts.filter((a) => a.kind === "xref");
        assert(xrefs.some((x) => x.from === "ROM.8.1" && x.to === "2CO.5.21"), `Expected ROM.8.1 -> 2CO.5.21 xref, got ${JSON.stringify(xrefs)}`);
        assert(
          notes.some(
            (n) =>
              n.ref === "ROM.8.1" &&
              n.text.includes("he made him who knew no sin to be sin for us [[2CO.5.21]]") &&
              n.inlineRefs.includes("2CO.5.21"),
          ),
          `Expected preserved paraphrase note with inline [[2CO.5.21]] on ROM.8.1, got ${JSON.stringify(notes)}`,
        );
        const paraPos = preview.indexOf("he made him who knew no sin to be sin for us [[2CO.5.21]]");
        const xrefPos = preview.indexOf("xref -> 2CO.5.21");
        assert(paraPos >= 0 && xrefPos > paraPos, `Paraphrase must sit directly above its xref:\n${preview}`);
        assert(
          links.some((l) => l.fromRef === "ROM.8.1" && l.toRef === "2CO.5.21" && l.paraphrase.includes("knew no sin")),
          `Expected paraphraseLinks tie for ROM.8.1 -> 2CO.5.21, got ${JSON.stringify(links)}`,
        );
      },
    },
    {
      id: "scoped_unmarked_inline_paraphrase_php1_6",
      source: "by human:dylan\n\n::: Romans 8\nPaul's confidence isn't wishful thinking — he who began a good work in you will carry it on to completion.\n:::\n",
      check: (preview, full, links) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        const xrefs = doc.artifacts.filter((a) => a.kind === "xref");
        assert(
          notes.some(
            (n) =>
              n.ref === "ROM.8" &&
              n.text.includes("wishful thinking") &&
              n.text.includes("completion [[PHP.1.6]].") &&
              n.inlineRefs.includes("PHP.1.6"),
          ),
          `Verbatim note with inline [[PHP.1.6]] missing on ROM.8: ${JSON.stringify(notes)}`,
        );
        assert(xrefs.some((x) => x.from === "ROM.8" && x.to === "PHP.1.6"), `Missing ROM.8 -> PHP.1.6 inline paraphrase xref (got ${JSON.stringify(xrefs)})`);
        const notePos = preview.indexOf("wishful thinking");
        const xrefPos = preview.indexOf("xref -> PHP.1.6");
        assert(notePos >= 0 && xrefPos > notePos, `Note must sit directly above xref -> PHP.1.6:\n${preview}`);
        assert(
          links.some((l) => l.fromRef === "ROM.8" && l.toRef === "PHP.1.6" && l.paraphrase.includes("good work")),
          `Expected paraphraseLinks tie for ROM.8 -> PHP.1.6, got ${JSON.stringify(links)}`,
        );
      },
    },
    {
      id: "date_header_sermon_outline_and_biblical_name_prayer_noise",
      source: "by human:dylan\n\n:::\nOct 19, 2026\n1 Corinthians 10 #sermon\n- Conscience matters but is not master\n- Pray for Mark's knee surgery Thursday\n:::\n",
      check: (_preview, full) => {
        const doc = parseDocument(full);
        const notes = doc.artifacts.filter((a) => a.kind === "note");
        assert(notes.length === 1 && notes[0].ref === "1CO.10.29", `Expected 1 note on 1CO.10.29, got ${JSON.stringify(notes)}`);
        assert(full.includes("date 2026-10-19"), "Expected extracted date 2026-10-19");
        assert(!notes[0].text.toLowerCase().includes("surgery"), "Prayer request leaked into 1CO.10.29 note");
      },
    },
  ];

  const mlLatencies: number[] = [];
  for (const mc of mlSuite) {
    const t0 = performance.now();
    const res = convertDraftBlocksWasm(mc.source, { activeTranslation: "BSB", today: "2026-12-22" });
    mlLatencies.push(performance.now() - t0);
    mc.check(res.preview, res.source, res.paraphraseLinks ?? []);
  }
  // Verify unified `wasm_plan_capture` zero-prose router matches `il-bert-q8-v1` + `v6-Det`
  const capPlan = planCaptureWasm({
    spans: [
      { id: 0, text: "Romans 8:1", detectedRefs: ["ROM.8.1"] },
      { id: 1, text: "Forensic acquittal: no condemnation in Christ Jesus.", detectedRefs: [] },
      { id: 2, text: "cf. John 3:18", detectedRefs: ["JHN.3.18"] },
      { id: 3, text: "Buy coffee filters after church", detectedRefs: [] },
      { id: 4, text: "Sent from my reMarkable", detectedRefs: [] },
    ],
    today: "2026-12-22",
    activeTranslation: "BSB",
  }) as { ok: boolean; plan: Record<string, { kind: string; ref: string; to_ref: string; filter_reason: string }> };
  assert(
    capPlan.ok &&
      capPlan.plan.s0?.kind === "header" &&
      capPlan.plan.s1?.kind === "note" &&
      capPlan.plan.s1?.ref === "ROM.8.1" &&
      capPlan.plan.s2?.kind === "xref" &&
      capPlan.plan.s2?.to_ref === "JHN.3.18" &&
      capPlan.plan.s3?.kind === "filter" &&
      capPlan.plan.s4?.kind === "filter",
    `wasm_plan_capture check failed: ${JSON.stringify(capPlan)}`,
  );
  mlLatencies.sort((a, b) => a - b);
  const mlP50 = mlLatencies[Math.floor(mlLatencies.length * 0.5)] ?? 0;
  console.log(
    `ALL PURE-RUST IL-BERT-Q8-V1 EXTRACT CHECKS PASSED ` +
      `(golden=${extGolden.cases.length}/${extGolden.cases.length}, baseline=${vectors.cases.length}/${vectors.cases.length} 0-regression, ` +
      `mlSuite=${mlSuite.length}/${mlSuite.length}, load=${extLoadMs.toFixed(1)}ms, p50=${mlP50.toFixed(2)}ms).`,
  );
}
