#!/usr/bin/env bun
/**
 * Builds, compresses (Brotli-11 text mode LGWIN=24 + deterministic Gzip-9), verifies,
 * and incrementally uploads Interleaf's Open `.leaf` Library to Cloudflare R2 (`interleaf-library`).
 *
 * Canonical source of truth is `dpshde/interleaf-library` (`packs.json` + `leaf/`).
 *
 * Served by Worker at:
 *   GET /library/catalog.json   (Brotli-11 / Gzip-9 / plain JSON via Accept-Encoding)
 *   GET /library/<path>.leaf    (Brotli-11 / Gzip-9 / plain UTF-8 .leaf via Accept-Encoding)
 *   GET /library/graphs/<id>.graph.json (Pre-computed whole-work Rust Atlas JSON)
 *
 * Usage:
 *   mise run pipe:publish                           # clone dpshde/interleaf-library, verify, compress, upload to R2
 *   mise run pipe:publish -- --source-dir=../interleaf-library # publish from a local clone of dpshde/interleaf-library
 *   mise run pipe:publish -- --build-only           # verify & compress locally into exports/r2-stage/ without uploading
 *   mise run pipe:publish -- --force                # re-upload all objects ignoring local hash cache
 *   mise run pipe:publish -- --from-pipes           # run legacy local pipe-commentaries.ts scrapers into exports/leaf/
 *   mise run pipe:publish -- --from-pipes --skip-export # compress & upload existing exports/leaf/
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { buildLeafAtlas, parseDocument } from "../src/core/parser";
import { getBooksCatalog, initInterleafWasm } from "../src/core/wasm-bridge";

const GH_LIBRARY_REPO = "dpshde/interleaf-library";

export type LibraryQuality = "clean" | "minor-artifacts" | "raw-ocr";

interface CanonicalPackSpec {
  readonly id: string;
  readonly category: LibraryCategory;
  readonly title: string;
  readonly shortTitle: string;
  readonly author: string;
  readonly by: string;
  readonly description: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly quality?: LibraryQuality;
  readonly qualityNote?: string;
  readonly upstreamUrl: string;
  readonly kind: "single" | "sharded";
  readonly path?: string;
  readonly dir?: string;
  readonly r2Path?: string;
  readonly r2Dir?: string;
  readonly r2FullPath?: string;
}

interface CanonicalPacksManifest {
  readonly version: number;
  readonly packs: readonly CanonicalPackSpec[];
}

export type LibraryCategory =
  | "study-notes"
  | "commentaries"
  | "church-fathers"
  | "creeds"
  | "xrefs";

export interface CatalogBookShard {
  readonly path: string;
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
  readonly brBytes: number;
  readonly gzBytes: number;
  readonly sha256: string;
}

export interface CatalogPack {
  readonly id: string;
  readonly category: LibraryCategory;
  readonly title: string;
  readonly shortTitle: string;
  readonly author: string;
  readonly by: string;
  readonly description: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly quality?: LibraryQuality;
  readonly qualityNote?: string;
  readonly upstreamUrl: string;
  readonly kind: "single" | "sharded";
  readonly notes: number;
  readonly xrefs: number;
  readonly chains: number;
  readonly rawBytes: number;
  readonly brBytes: number;
  readonly gzBytes: number;
  readonly path?: string;
  readonly sha256?: string;
  readonly graphPath?: string;
  readonly graphRawBytes?: number;
  readonly graphBrBytes?: number;
  readonly graphGzBytes?: number;
  readonly graphLinks?: number;
  readonly books?: Record<string, CatalogBookShard>;
}

export interface LibraryCatalog {
  readonly version: 1;
  readonly bucket: string;
  readonly updatedAt: string;
  readonly totals: {
    readonly packs: number;
    readonly files: number;
    readonly notes: number;
    readonly xrefs: number;
    readonly chains: number;
    readonly rawBytes: number;
    readonly brBytes: number;
    readonly gzBytes: number;
  };
  readonly packs: CatalogPack[];
}

interface PackSpec {
  readonly id: string;
  readonly manifestKey: string;
  readonly category: LibraryCategory;
  readonly shortTitle: string;
  readonly author: string;
  readonly description: string;
  readonly pipeArgs: string[];
  readonly preferredKind: "single" | "sharded";
}

const DEFAULT_PATRISTIC_BOOKS = ["PHM", "JUD", "2JN", "3JN", "TIT", "COL", "PHP", "GAL", "EPH", "ROM"];

const LIBRARY_SPECS: readonly PackSpec[] = [
  // Cross-references & Textual Criticism
  {
    id: "tsk",
    manifestKey: "tsk/openbible",
    category: "xrefs",
    shortTitle: "Treasury of Scripture Knowledge",
    author: "OpenBible.info (CC-BY 4.0)",
    description: "341,488 positive-voted cross-references across all 66 books (94.3% Bible coverage) derived from TSK.",
    pipeArgs: ["tsk", "--min-votes=1", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "quotingpassages",
    manifestKey: "helloao/quotingpassages",
    category: "xrefs",
    shortTitle: "Quoting Scripture",
    author: "CrossWire Public Domain",
    description: "Typed OT/NT quotations, allusions, fulfillments, and parallels across 60 books.",
    pipeArgs: ["helloao", "quotingpassages", "--shard=single", "--strict"],
    preferredKind: "single",
  },
  {
    id: "spurious",
    manifestKey: "helloao/spurious",
    category: "xrefs",
    shortTitle: "Tischendorf Notes",
    author: "Constantin von Tischendorf",
    description: "Textual-criticism notes on major New Testament manuscript variants across 19 books.",
    pipeArgs: ["helloao", "spurious", "--shard=single", "--strict"],
    preferredKind: "single",
  },
  // Creeds & Confessions (inverted Scripture proof-texts + doctrinal chains)
  {
    id: "westminster_confession_of_faith",
    manifestKey: "creeds/westminster_confession_of_faith",
    category: "creeds",
    shortTitle: "Westminster Confession",
    author: "Westminster Assembly (1647)",
    description: "Confession proof-texts anchored to Scripture with 442 doctrinal chains.",
    pipeArgs: ["creeds", "westminster_confession_of_faith", "--strict"],
    preferredKind: "single",
  },
  {
    id: "heidelberg_catechism",
    manifestKey: "creeds/heidelberg_catechism",
    category: "creeds",
    shortTitle: "Heidelberg Catechism",
    author: "Ursinus & Olevianus (1563)",
    description: "129 Q&As inverted onto Scripture with 298 doctrinal proof-text chains.",
    pipeArgs: ["creeds", "heidelberg_catechism", "--strict"],
    preferredKind: "single",
  },
  {
    id: "westminster_larger_catechism",
    manifestKey: "creeds/westminster_larger_catechism",
    category: "creeds",
    shortTitle: "Westminster Larger",
    author: "Westminster Assembly (1648)",
    description: "Detailed Reformed catechism proof-texts and multi-verse doctrinal chains.",
    pipeArgs: ["creeds", "westminster_larger_catechism", "--strict"],
    preferredKind: "single",
  },
  {
    id: "1695_baptist_catechism",
    manifestKey: "creeds/1695_baptist_catechism",
    category: "creeds",
    shortTitle: "1695 Baptist Catechism",
    author: "William Collins (1695)",
    description: "Classic Particular Baptist catechism proof-texts and doctrinal chains.",
    pipeArgs: ["creeds", "1695_baptist_catechism", "--strict"],
    preferredKind: "single",
  },
  {
    id: "catechism-refs",
    manifestKey: "andcross/catechism-refs",
    category: "creeds",
    shortTitle: "Catechism & CCC Index",
    author: "Catholic, Orthodox, Lutheran & Reformed Catechisms",
    description: "Catechism of the Catholic Church paragraph refs plus Roman, Philaret, Luther & Westminster proof-texts.",
    pipeArgs: ["andcross", "catechism-refs", "--shard=single", "--strict"],
    preferredKind: "single",
  },
  // Study Notes (per-book shards for instant per-book mounting)
  {
    id: "tyndale",
    manifestKey: "helloao/tyndale",
    category: "study-notes",
    shortTitle: "Tyndale Open Study Notes",
    author: "Tyndale House Publishers",
    description: "Modern, accessible verse notes and book introductions across 65 books.",
    pipeArgs: ["helloao", "tyndale", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "geneva",
    manifestKey: "helloao/geneva",
    category: "study-notes",
    shortTitle: "Geneva Bible Notes (1599)",
    author: "Geneva Reformers (1599)",
    description: "Concise historic Reformation margin notes across 63 books.",
    pipeArgs: ["helloao", "geneva", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "unfoldingword",
    manifestKey: "unfoldingword/en_tn",
    category: "study-notes",
    shortTitle: "unfoldingWord Notes",
    author: "unfoldingWord Contributors",
    description: "Exegetical translation notes with Greek/Hebrew phrase quotes across all 66 books.",
    pipeArgs: ["unfoldingword", "all", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "john-wesley",
    manifestKey: "ccel/john-wesley",
    category: "study-notes",
    shortTitle: "Wesley's Explanatory Notes",
    author: "John Wesley",
    description: "Concise verse-by-verse Old & New Testament explanatory notes from native CCEL ThML XML.",
    pipeArgs: ["ccel", "john-wesley", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "hymns",
    manifestKey: "andcross/hymns",
    category: "study-notes",
    shortTitle: "Classic Hymns by Verse",
    author: "Historic Hymnals (CC0 Index)",
    description: "3,498 classic Christian hymns and metrical psalms anchored to the verses they paraphrase or quote.",
    pipeArgs: ["andcross", "hymns", "--shard=single", "--strict"],
    preferredKind: "single",
  },
  // Classic Commentaries
  {
    id: "treasury-of-david",
    manifestKey: "andcross/treasury-of-david",
    category: "commentaries",
    shortTitle: "Spurgeon: Treasury of David",
    author: "C. H. Spurgeon",
    description: "Complete verse-by-verse exposition, quaint sayings, and preaching hints across all 150 Psalms.",
    pipeArgs: ["andcross", "treasury-of-david", "--shard=single", "--strict"],
    preferredKind: "single",
  },
  {
    id: "haydock",
    manifestKey: "andcross/haydock",
    category: "commentaries",
    shortTitle: "Haydock Catholic Commentary",
    author: "George Leo Haydock (1859)",
    description: "Verse-by-verse Catholic commentary across 77 books including 11 Deuterocanonical books.",
    pipeArgs: ["andcross", "haydock", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "barnes-nt",
    manifestKey: "andcross/barnes-nt",
    category: "commentaries",
    shortTitle: "Barnes' NT Notes",
    author: "Albert Barnes",
    description: "Plain, practical verse-by-verse commentary across all 27 New Testament books.",
    pipeArgs: ["andcross", "barnes-nt", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "matthew-henry",
    manifestKey: "ccel/matthew-henry",
    category: "commentaries",
    shortTitle: "Matthew Henry's Commentary",
    author: "Matthew Henry",
    description: "Complete devotional and expository commentary across all 66 books from native CCEL ThML XML.",
    pipeArgs: ["ccel", "matthew-henry", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "john-calvin",
    manifestKey: "helloao/john-calvin",
    category: "commentaries",
    shortTitle: "Calvin's Commentaries",
    author: "John Calvin",
    description: "Verse-anchored Reformation exegesis with Unicode Hebrew & Greek across 48 books.",
    pipeArgs: ["ccel", "john-calvin", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "keil-delitzsch",
    manifestKey: "helloao/keil-delitzsch",
    category: "commentaries",
    shortTitle: "Keil & Delitzsch (OT)",
    author: "C.F. Keil & F. Delitzsch",
    description: "Classic philological and historical Old Testament commentary across 39 books.",
    pipeArgs: ["helloao", "keil-delitzsch", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "jamieson-fausset-brown",
    manifestKey: "helloao/jamieson-fausset-brown",
    category: "commentaries",
    shortTitle: "Jamieson-Fausset-Brown",
    author: "Jamieson, Fausset & Brown",
    description: "Compact critical and explanatory commentary across all 66 books.",
    pipeArgs: ["helloao", "jamieson-fausset-brown", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "luther",
    manifestKey: "helloao/luther",
    category: "commentaries",
    shortTitle: "Luther on Galatians",
    author: "Martin Luther",
    description: "Verse-by-verse Reformation commentary on Paul's Epistle to the Galatians.",
    pipeArgs: ["ccel", "luther", "--shard=single", "--strict"],
    preferredKind: "single",
  },
  // Church Fathers
  {
    id: "ante-nicene-citations",
    manifestKey: "andcross/ante-nicene-citations",
    category: "church-fathers",
    shortTitle: "Early Church Fathers Citations",
    author: "59 Early Church Fathers",
    description: "27,000+ Ante-Nicene & Early Church Father Scripture quotations and allusions attributed per Father.",
    pipeArgs: ["andcross", "ante-nicene-citations", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "catena",
    manifestKey: "helloao/catena",
    category: "church-fathers",
    shortTitle: "Aquinas: Catena Aurea",
    author: "Thomas Aquinas (comp.)",
    description: "Gospel commentary woven from Augustine, Chrysostom, Jerome, Ambrose & more.",
    pipeArgs: ["ccel", "catena", "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
  {
    id: "patristic",
    manifestKey: "patristic/commentaries",
    category: "church-fathers",
    shortTitle: "Church Fathers Anthology",
    author: "Early Church Fathers",
    description: "Verse-by-verse patristic notes attributed per Father (Chrysostom, Augustine, Jerome, Bede).",
    pipeArgs: ["patristic", ...DEFAULT_PATRISTIC_BOOKS, "--shard=book", "--strict"],
    preferredKind: "sharded",
  },
];

interface PipeFileRecord {
  path: string;
  bytes: number;
  sha256: string;
  marks: number;
  notes: number;
  xrefs: number;
  reads: number;
  chains: number;
  errors: number;
  warnings: number;
  idempotent: boolean;
}

interface PipePackRecord {
  id: string;
  pipe: string;
  title: string;
  by: string;
  license: string;
  licenseUrl: string | null;
  upstreamUrl: string;
  exportedAt: string;
  skipped: number;
  importerWarnings: number;
  files: PipeFileRecord[];
}

interface PipeManifest {
  packs: Record<string, PipePackRecord>;
}

function compressBrotli11Text(raw: Buffer): Buffer {
  const br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
      [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  });
  // Round-trip integrity check
  const back = zlib.brotliDecompressSync(br);
  if (!back.equals(raw)) {
    throw new Error("Brotli-11 round-trip mismatch!");
  }
  return br;
}

function compressGzip9Deterministic(raw: Buffer): Buffer {
  const gz = zlib.gzipSync(raw, { level: 9 });
  // Zero mtime (bytes 4..7) and set OS byte (byte 9) = 255 for deterministic output
  gz[4] = 0;
  gz[5] = 0;
  gz[6] = 0;
  gz[7] = 0;
  gz[9] = 255;
  const back = zlib.gunzipSync(gz);
  if (!back.equals(raw)) {
    throw new Error("Gzip-9 round-trip mismatch!");
  }
  return gz;
}

function extractLeafBody(raw: string): string {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const startIdx = lines.findIndex(
    (line) => line.startsWith("@") || line.startsWith("chain ") || line.startsWith("rule "),
  );
  if (startIdx < 0) return "";
  return lines.slice(startIdx).join("\n").trim();
}

function escapeQuotedTitle(title: string): string {
  return title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function assembleFullPackLeaf(
  rec: {
    readonly title: string;
    readonly upstreamUrl: string;
    readonly license: string;
    readonly licenseUrl: string | null;
    readonly by: string;
  },
  orderedShards: readonly { readonly bookCode: string; readonly rawText: string }[],
): string {
  const licenseLine = rec.licenseUrl ? `${rec.license} (${rec.licenseUrl})` : rec.license;
  const headerLines = [
    `# Source: ${rec.title}`,
    `# Upstream: ${rec.upstreamUrl}`,
    `# License: ${licenseLine}`,
    `title "${escapeQuotedTitle(rec.title)}"`,
    `v11n eng`,
    `by ${rec.by}`,
  ];
  const bodies = orderedShards.map((s) => extractLeafBody(s.rawText)).filter((b) => b.length > 0);
  return `${headerLines.join("\n")}\n\n${bodies.join("\n\n")}\n`;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }
  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

let nextRequestSlotAt = 0;
let rateLimitPauseUntil = 0;

async function waitForR2Slot(): Promise<void> {
  while (true) {
    const now = Date.now();
    const waitUntil = Math.max(nextRequestSlotAt, rateLimitPauseUntil);
    if (now < waitUntil) {
      await new Promise((r) => setTimeout(r, waitUntil - now));
      continue;
    }
    // Cloudflare R2 API allows 1,200 requests / 300s (4 req/s); pace at ~3.3 req/s
    nextRequestSlotAt = now + 300;
    return;
  }
}

async function uploadR2Object(bucket: string, key: string, filePath: string, contentType: string): Promise<void> {
  const maxAttempts = 6;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    await waitForR2Slot();
    const proc = Bun.spawn(
      [
        "bunx",
        "cf",
        "r2",
        "objects",
        "put",
        key,
        "--bucket-name",
        bucket,
        "--file",
        filePath,
        "--content-type",
        contentType,
        "--quiet",
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const exit = await proc.exited;
    if (exit === 0) return;
    const errTxt = await new Response(proc.stderr).text();
    const isRateLimit = /429|10500|rate_limit/i.test(errTxt);
    if (attempt === maxAttempts) {
      throw new Error(`R2 upload failed for '${key}' (exit ${exit}): ${errTxt.trim()}`);
    }
    const backoffMs = isRateLimit ? Math.min(180_000, attempt * 35_000) : attempt * 1_500;
    if (isRateLimit) {
      rateLimitPauseUntil = Math.max(rateLimitPauseUntil, Date.now() + backoffMs);
      console.log(`  [rate-limit] pausing ${Math.round(backoffMs / 1000)}s before retrying '${key}' (attempt ${attempt}/${maxAttempts})...`);
    }
    await new Promise((r) => setTimeout(r, backoffMs));
  }
}

interface UploadQueueItem {
  readonly key: string;
  readonly filePath: string;
  readonly contentType: string;
  readonly sha256: string;
}

async function fetchLiveUnchangedKeys(stagedCatalog: LibraryCatalog): Promise<Set<string>> {
  const unchanged = new Set<string>();
  try {
    const res = await fetch("https://interleaf.bible/library/catalog.json", {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return unchanged;
    const live = (await res.json()) as LibraryCatalog;
    if (!live || !Array.isArray(live.packs)) return unchanged;

    const livePackSig = new Map<string, string>();
    const liveGraphSig = new Map<string, string>();
    const liveBookSig = new Map<string, string>();
    for (const p of live.packs) {
      livePackSig.set(p.path, `${p.sha256}:${p.brBytes}:${p.gzBytes}`);
      if (p.graphPath) {
        liveGraphSig.set(p.graphPath, `${p.sha256}:${p.graphRawBytes}:${p.graphBrBytes}:${p.graphGzBytes}:${p.graphLinks}`);
      }
      if (p.books) {
        for (const b of Object.values(p.books)) {
          liveBookSig.set(b.path, `${b.sha256}:${b.brBytes}:${b.gzBytes}`);
        }
      }
    }

    for (const p of stagedCatalog.packs) {
      if (livePackSig.get(p.path) === `${p.sha256}:${p.brBytes}:${p.gzBytes}`) {
        unchanged.add(`${p.path}.br`);
        unchanged.add(`${p.path}.gz`);
      }
      if (
        p.graphPath &&
        liveGraphSig.get(p.graphPath) === `${p.sha256}:${p.graphRawBytes}:${p.graphBrBytes}:${p.graphGzBytes}:${p.graphLinks}`
      ) {
        unchanged.add(`${p.graphPath}.br`);
        unchanged.add(`${p.graphPath}.gz`);
      }
      if (p.books) {
        for (const b of Object.values(p.books)) {
          if (liveBookSig.get(b.path) === `${b.sha256}:${b.brBytes}:${b.gzBytes}`) {
            unchanged.add(`${b.path}.br`);
            unchanged.add(`${b.path}.gz`);
          }
        }
      }
    }
  } catch {
    // Offline or first publish — fall back to local hash cache only.
  }
  return unchanged;
}

async function uploadR2Queue(
  bucket: string,
  uploadQueue: readonly UploadQueueItem[],
  stagedCatalog: LibraryCatalog,
  hashCachePath: string,
  forceUpload: boolean,
): Promise<void> {
  let uploadedHashes: Record<string, string> = {};
  if (!forceUpload && fs.existsSync(hashCachePath)) {
    try {
      uploadedHashes = JSON.parse(fs.readFileSync(hashCachePath, "utf8")) as Record<string, string>;
    } catch {
      uploadedHashes = {};
    }
  }

  const liveUnchanged = forceUpload ? new Set<string>() : await fetchLiveUnchangedKeys(stagedCatalog);
  const allPending = uploadQueue.filter(
    (item) => uploadedHashes[item.key] !== item.sha256 && !liveUnchanged.has(item.key),
  );
  // Always publish catalog.json.{br,gz} last so readers never observe dangling references
  const dataPending = allPending.filter((item) => !item.key.startsWith("catalog.json."));
  const catalogPending = allPending.filter((item) => item.key.startsWith("catalog.json."));

  const totalPending = dataPending.length + catalogPending.length;
  console.log(
    `\nUploading ${totalPending}/${uploadQueue.length} objects to R2 bucket '${bucket}' (skipping ${uploadQueue.length - totalPending} unchanged)...`,
  );

  const flushCache = (): void => {
    fs.mkdirSync(path.dirname(hashCachePath), { recursive: true });
    fs.writeFileSync(hashCachePath, `${JSON.stringify(uploadedHashes, null, 2)}\n`, "utf8");
  };

  const tUp = Date.now();
  let done = 0;
  try {
    await mapConcurrent(dataPending, 4, async (item) => {
      await uploadR2Object(bucket, item.key, item.filePath, item.contentType);
      uploadedHashes[item.key] = item.sha256;
      done++;
      if (done % 25 === 0 || done === dataPending.length) {
        flushCache();
      }
      if (done % 50 === 0 || done === totalPending) {
        const elapsed = ((Date.now() - tUp) / 1000).toFixed(1);
        console.log(`  uploaded ${done}/${totalPending} (${elapsed}s)`);
      }
    });
    for (const item of catalogPending) {
      await uploadR2Object(bucket, item.key, item.filePath, item.contentType);
      uploadedHashes[item.key] = item.sha256;
      done++;
      if (done === totalPending) {
        const elapsed = ((Date.now() - tUp) / 1000).toFixed(1);
        console.log(`  uploaded ${done}/${totalPending} (${elapsed}s)`);
      }
    }
    for (const item of uploadQueue) {
      if (liveUnchanged.has(item.key)) uploadedHashes[item.key] = item.sha256;
    }
  } finally {
    flushCache();
  }
}

function collectStagedUploadQueue(stageDir: string, stagedCatalog: LibraryCatalog): UploadQueueItem[] {
  const queue: UploadQueueItem[] = [];
  const seen = new Set<string>();
  const addPair = (relPath: string, contentType: string): void => {
    for (const ext of [".br", ".gz"]) {
      const key = `${relPath}${ext}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const filePath = path.join(stageDir, key);
      if (!fs.existsSync(filePath)) {
        throw new Error(`Missing staged file '${filePath}' (run without --upload-staged to rebuild)`);
      }
      const sha256 = crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
      queue.push({ key, filePath, contentType, sha256 });
    }
  };

  for (const p of stagedCatalog.packs) {
    addPair(p.path, "text/plain; charset=utf-8");
    if (p.books) {
      for (const b of Object.values(p.books)) {
        addPair(b.path, "text/plain; charset=utf-8");
      }
    }
    if (p.graphPath) {
      addPair(p.graphPath, "application/json; charset=utf-8");
    }
  }
  addPair("catalog.json", "application/json; charset=utf-8");
  return queue;
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const buildOnly = args.has("--build-only");
  const uploadStaged = args.has("--upload-staged");
  const fromPipes = args.has("--from-pipes") || args.has("--skip-export");
  const skipExport = args.has("--skip-export");
  const graphsOnly = args.has("--graphs-only");
  const forceUpload = args.has("--force");
  const sourceDirArg =
    process.argv
      .slice(2)
      .find((a) => a.startsWith("--source-dir="))
      ?.slice("--source-dir=".length) ?? null;
  const bucket =
    process.argv
      .slice(2)
      .find((a) => a.startsWith("--bucket="))
      ?.slice("--bucket=".length) ?? "interleaf-library";

  const root = process.cwd();
  const leafDir = path.join(root, "exports/leaf");
  const stageDir = path.join(root, "exports/r2-stage");
  const hashCachePath = path.join(root, "exports/r2-uploaded-hashes.json");

  if (uploadStaged) {
    const stagedCatPath = path.join(stageDir, "catalog.json");
    if (!fs.existsSync(stagedCatPath)) {
      throw new Error(`--upload-staged requires ${stagedCatPath} (run without --upload-staged first).`);
    }
    const stagedCatalog = JSON.parse(fs.readFileSync(stagedCatPath, "utf8")) as LibraryCatalog;
    const queue = collectStagedUploadQueue(stageDir, stagedCatalog);
    await uploadR2Queue(bucket, queue, stagedCatalog, hashCachePath, forceUpload);
    console.log(`\nPublished staged Open .leaf Library (${stagedCatalog.packs.length} packs) to R2 bucket '${bucket}' cleanly.`);
    return;
  }

  const stagePackGraph = (
    packId: string,
    fullLeafText: string,
    queue: Array<{ key: string; filePath: string; contentType: string; sha256: string }>,
  ) => {
    const t0 = Date.now();
    const atlas = buildLeafAtlas(fullLeafText, 900);
    const ms = Date.now() - t0;
    const relGraphPath = `graphs/${packId}.graph.json`;
    const rawBuf = Buffer.from(`${JSON.stringify(atlas)}\n`, "utf8");
    const brBuf = compressBrotli11Text(rawBuf);
    const gzBuf = compressGzip9Deterministic(rawBuf);
    const brStage = path.join(stageDir, `${relGraphPath}.br`);
    const gzStage = path.join(stageDir, `${relGraphPath}.gz`);
    fs.mkdirSync(path.dirname(brStage), { recursive: true });
    fs.writeFileSync(brStage, brBuf);
    fs.writeFileSync(gzStage, gzBuf);
    queue.push({
      key: `${relGraphPath}.br`,
      filePath: brStage,
      contentType: "application/json; charset=utf-8",
      sha256: crypto.createHash("sha256").update(brBuf).digest("hex"),
    });
    queue.push({
      key: `${relGraphPath}.gz`,
      filePath: gzStage,
      contentType: "application/json; charset=utf-8",
      sha256: crypto.createHash("sha256").update(gzBuf).digest("hex"),
    });
    console.log(
      `  [GRAPH] ${packId.padEnd(32)} ${String(atlas.books.nodes.length).padStart(2)} bk · ${String(atlas.chapters.nodes.length).padStart(4)} ch · ${String(atlas.stats.totalLinks).padStart(6)} links | raw=${formatBytes(rawBuf.length).padStart(8)} -> br11=${formatBytes(brBuf.length).padStart(7)} (${ms}ms)`,
    );
    return {
      graphPath: relGraphPath,
      graphRawBytes: rawBuf.length,
      graphBrBytes: brBuf.length,
      graphGzBytes: gzBuf.length,
      graphLinks: atlas.stats.totalLinks,
    };
  };

  if (graphsOnly) {
    await initInterleafWasm();
    fs.mkdirSync(stageDir, { recursive: true });
    const liveCatalogRes = await fetch("https://interleaf.bible/library/catalog.json", {
      headers: { Accept: "application/json" },
    });
    if (!liveCatalogRes.ok) {
      throw new Error(`Could not fetch live library catalog (HTTP ${liveCatalogRes.status})`);
    }
    const liveCatalog = (await liveCatalogRes.json()) as LibraryCatalog;
    const uploadQueue: Array<{ key: string; filePath: string; contentType: string; sha256: string }> = [];
    const updatedPacks: CatalogPack[] = [];

    console.log(`Building pre-computed whole-work Atlas graphs for ${liveCatalog.packs.length} library packs...`);
    for (const pack of liveCatalog.packs) {
      if (!pack.path) {
        updatedPacks.push(pack);
        continue;
      }
      const localPath = path.join(leafDir, pack.path);
      let fullText: string;
      if (fs.existsSync(localPath)) {
        fullText = fs.readFileSync(localPath, "utf8");
      } else {
        const res = await fetch(`https://interleaf.bible/library/${pack.path}`, {
          headers: { Accept: "text/plain" },
        });
        if (!res.ok) {
          throw new Error(`Could not fetch full .leaf for ${pack.id} at ${pack.path} (HTTP ${res.status})`);
        }
        fullText = await res.text();
      }
      const gMeta = stagePackGraph(pack.id, fullText, uploadQueue);
      updatedPacks.push({
        ...pack,
        ...gMeta,
      });
    }

    const nextCatalog: LibraryCatalog = {
      ...liveCatalog,
      updatedAt: new Date().toISOString(),
      packs: updatedPacks,
    };
    const catalogRaw = Buffer.from(`${JSON.stringify(nextCatalog)}\n`, "utf8");
    const catalogBr = compressBrotli11Text(catalogRaw);
    const catalogGz = compressGzip9Deterministic(catalogRaw);
    const catRawPath = path.join(stageDir, "catalog.json");
    const catBrPath = path.join(stageDir, "catalog.json.br");
    const catGzPath = path.join(stageDir, "catalog.json.gz");
    fs.writeFileSync(catRawPath, catalogRaw);
    fs.writeFileSync(catBrPath, catalogBr);
    fs.writeFileSync(catGzPath, catalogGz);
    uploadQueue.push({
      key: "catalog.json.br",
      filePath: catBrPath,
      contentType: "application/json; charset=utf-8",
      sha256: crypto.createHash("sha256").update(catalogBr).digest("hex"),
    });
    uploadQueue.push({
      key: "catalog.json.gz",
      filePath: catGzPath,
      contentType: "application/json; charset=utf-8",
      sha256: crypto.createHash("sha256").update(catalogGz).digest("hex"),
    });

    if (buildOnly) {
      console.log(`--build-only set; staged ${uploadQueue.length} graph + catalog objects in ${stageDir}.`);
      return;
    }

    console.log(`\nUploading ${uploadQueue.length} pre-built graph + catalog objects to R2 bucket '${bucket}'...`);
    const tUp = Date.now();
    await mapConcurrent(uploadQueue, 8, async (item) => {
      await uploadR2Object(bucket, item.key, item.filePath, item.contentType);
    });
    console.log(`Published ${updatedPacks.length} whole-work Atlas graphs + updated catalog.json in ${((Date.now() - tUp) / 1000).toFixed(1)}s.`);
    return;
  }

  // 1. Canonical upstream path: build directly from dpshde/interleaf-library (packs.json + leaf/)
  if (!fromPipes) {
    await initInterleafWasm();
    const canonicalOrder = new Map<string, number>();
    getBooksCatalog().forEach((b, idx) => canonicalOrder.set(b.code, idx));

    let tempCloneDir: string | null = null;
    let ghRoot: string;
    if (sourceDirArg) {
      ghRoot = path.resolve(root, sourceDirArg);
    } else {
      tempCloneDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-library-pub-"));
      ghRoot = path.join(tempCloneDir, "repo");
      console.log(`Cloning canonical upstream ${GH_LIBRARY_REPO}...`);
      execFileSync("gh", ["repo", "clone", GH_LIBRARY_REPO, ghRoot, "--", "--depth", "1"], { stdio: "inherit" });
    }

    try {
      const packsPath = path.join(ghRoot, "packs.json");
      if (!fs.existsSync(packsPath)) {
        throw new Error(`Missing ${packsPath}. Ensure ${GH_LIBRARY_REPO} has packs.json at its root.`);
      }
      const manifest = JSON.parse(fs.readFileSync(packsPath, "utf8")) as CanonicalPacksManifest;
      if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.packs)) {
        throw new Error(`Invalid packs.json in ${ghRoot}`);
      }

      fs.mkdirSync(stageDir, { recursive: true });
      const uploadQueue: Array<{ key: string; filePath: string; contentType: string; sha256: string }> = [];
      const catalogPacks: CatalogPack[] = [];

      let totalFiles = 0;
      let totalNotes = 0;
      let totalXrefs = 0;
      let totalChains = 0;
      let totalRaw = 0;
      let totalBr = 0;
      let totalGz = 0;

      console.log(
        `\nCompiling ${manifest.packs.length} packs from ${ghRoot} with Brotli-11 (TEXT, LGWIN=24) + deterministic Gzip-9...`,
      );

      for (const spec of manifest.packs) {
        let pNotes = 0;
        let pXrefs = 0;
        let pChains = 0;
        let pRaw = 0;
        let pBr = 0;
        let pGz = 0;

        const booksMap: Record<string, CatalogBookShard> = {};
        const shardTexts: Array<{ bookCode: string; rawText: string }> = [];
        let singleR2Path: string | undefined;
        let singleSha: string | undefined;
        let singleText = "";

        if (spec.kind === "single") {
          const relFile = spec.path ?? `leaf/${spec.id}.leaf`;
          const absLeaf = path.join(ghRoot, relFile);
          const rawBuf = fs.readFileSync(absLeaf);
          const rawText = rawBuf.toString("utf8");
          const parsed = parseDocument(rawText);
          const errCount = parsed.diagnostics.filter((d) => d.severity === "error").length;
          if (errCount > 0) {
            throw new Error(`Parse error in ${relFile}: ${parsed.diagnostics[0]?.message ?? "invalid .leaf"}`);
          }
          for (const a of parsed.artifacts) {
            if (a.kind === "note") pNotes++;
            else if (a.kind === "xref") pXrefs++;
          }
          pChains = parsed.chains.length;

          const r2KeyBase = spec.r2Path ?? `${spec.id}.leaf`;
          const rawSha = crypto.createHash("sha256").update(rawBuf).digest("hex");
          const brBuf = compressBrotli11Text(rawBuf);
          const gzBuf = compressGzip9Deterministic(rawBuf);
          const brStage = path.join(stageDir, `${r2KeyBase}.br`);
          const gzStage = path.join(stageDir, `${r2KeyBase}.gz`);
          fs.mkdirSync(path.dirname(brStage), { recursive: true });
          fs.writeFileSync(brStage, brBuf);
          fs.writeFileSync(gzStage, gzBuf);

          uploadQueue.push({
            key: `${r2KeyBase}.br`,
            filePath: brStage,
            contentType: "text/plain; charset=utf-8",
            sha256: crypto.createHash("sha256").update(brBuf).digest("hex"),
          });
          uploadQueue.push({
            key: `${r2KeyBase}.gz`,
            filePath: gzStage,
            contentType: "text/plain; charset=utf-8",
            sha256: crypto.createHash("sha256").update(gzBuf).digest("hex"),
          });

          singleR2Path = r2KeyBase;
          singleSha = rawSha;
          singleText = rawText;
          pRaw = rawBuf.length;
          pBr = brBuf.length;
          pGz = gzBuf.length;
          totalFiles++;
        } else {
          const dirRel = (spec.dir ?? `leaf/${spec.id}`).replace(/\/+$/, "");
          const dirAbs = path.join(ghRoot, dirRel);
          const r2Dir = (spec.r2Dir ?? spec.id).replace(/^\/+|\/+$/g, "");
          const shardFiles = fs
            .readdirSync(dirAbs)
            .filter((f) => f.endsWith(".leaf"))
            .map((file) => ({ file, bookCode: path.basename(file, ".leaf").toUpperCase() }))
            .sort(
              (a, b) =>
                (canonicalOrder.get(a.bookCode) ?? 999) - (canonicalOrder.get(b.bookCode) ?? 999) ||
                a.bookCode.localeCompare(b.bookCode),
            );

          for (const sf of shardFiles) {
            const absLeaf = path.join(dirAbs, sf.file);
            const rawBuf = fs.readFileSync(absLeaf);
            const rawText = rawBuf.toString("utf8");
            const parsed = parseDocument(rawText);
            const errCount = parsed.diagnostics.filter((d) => d.severity === "error").length;
            if (errCount > 0) {
              throw new Error(`Parse error in ${dirRel}/${sf.file}: ${parsed.diagnostics[0]?.message ?? "invalid .leaf"}`);
            }
            let fNotes = 0;
            let fXrefs = 0;
            const fChains = parsed.chains.length;
            for (const a of parsed.artifacts) {
              if (a.kind === "note") fNotes++;
              else if (a.kind === "xref") fXrefs++;
            }

            const r2KeyBase = `${r2Dir}/${sf.file}`;
            const rawSha = crypto.createHash("sha256").update(rawBuf).digest("hex");
            const brBuf = compressBrotli11Text(rawBuf);
            const gzBuf = compressGzip9Deterministic(rawBuf);
            const brStage = path.join(stageDir, `${r2KeyBase}.br`);
            const gzStage = path.join(stageDir, `${r2KeyBase}.gz`);
            fs.mkdirSync(path.dirname(brStage), { recursive: true });
            fs.writeFileSync(brStage, brBuf);
            fs.writeFileSync(gzStage, gzBuf);

            uploadQueue.push({
              key: `${r2KeyBase}.br`,
              filePath: brStage,
              contentType: "text/plain; charset=utf-8",
              sha256: crypto.createHash("sha256").update(brBuf).digest("hex"),
            });
            uploadQueue.push({
              key: `${r2KeyBase}.gz`,
              filePath: gzStage,
              contentType: "text/plain; charset=utf-8",
              sha256: crypto.createHash("sha256").update(gzBuf).digest("hex"),
            });

            pNotes += fNotes;
            pXrefs += fXrefs;
            pChains += fChains;
            pRaw += rawBuf.length;
            pBr += brBuf.length;
            pGz += gzBuf.length;
            totalFiles++;

            shardTexts.push({ bookCode: sf.bookCode, rawText });
            booksMap[sf.bookCode] = {
              path: r2KeyBase,
              notes: fNotes,
              xrefs: fXrefs,
              chains: fChains,
              rawBytes: rawBuf.length,
              brBytes: brBuf.length,
              gzBytes: gzBuf.length,
              sha256: rawSha,
            };
          }
        }

        const isSingle = spec.kind === "single";
        let fullPath = singleR2Path;
        let fullSha = singleSha;
        let fullRawBytes = pRaw;
        let fullBrBytes = pBr;
        let fullGzBytes = pGz;
        let fullLeafTextForGraph = singleText;

        if (!isSingle && shardTexts.length > 0) {
          const fullText = assembleFullPackLeaf(spec, shardTexts);
          fullLeafTextForGraph = fullText;
          const tParse = Date.now();
          const parsed = parseDocument(fullText);
          const parseMs = Date.now() - tParse;
          const errCount = parsed.diagnostics.filter((d) => d.severity === "error").length;
          if (errCount > 0) {
            throw new Error(`Assembled full .leaf for '${spec.id}' has ${errCount} parse error(s)!`);
          }

          const relFullPath = spec.r2FullPath ?? `${spec.id}.leaf`;
          const fullRawBuf = Buffer.from(fullText, "utf8");
          const fullBrBuf = compressBrotli11Text(fullRawBuf);
          const fullGzBuf = compressGzip9Deterministic(fullRawBuf);
          const fullBrStage = path.join(stageDir, `${relFullPath}.br`);
          const fullGzStage = path.join(stageDir, `${relFullPath}.gz`);
          fs.mkdirSync(path.dirname(fullBrStage), { recursive: true });
          fs.writeFileSync(fullBrStage, fullBrBuf);
          fs.writeFileSync(fullGzStage, fullGzBuf);

          uploadQueue.push({
            key: `${relFullPath}.br`,
            filePath: fullBrStage,
            contentType: "text/plain; charset=utf-8",
            sha256: crypto.createHash("sha256").update(fullBrBuf).digest("hex"),
          });
          uploadQueue.push({
            key: `${relFullPath}.gz`,
            filePath: fullGzStage,
            contentType: "text/plain; charset=utf-8",
            sha256: crypto.createHash("sha256").update(fullGzBuf).digest("hex"),
          });

          fullPath = relFullPath;
          fullSha = crypto.createHash("sha256").update(fullRawBuf).digest("hex");
          fullRawBytes = fullRawBuf.length;
          fullBrBytes = fullBrBuf.length;
          fullGzBytes = fullGzBuf.length;
          totalFiles++;

          const fullPct = ((1 - fullBrBytes / Math.max(1, fullRawBytes)) * 100).toFixed(1);
          console.log(
            `  [FULL] ${relFullPath.padEnd(32)} ${String(shardTexts.length).padStart(2)} books  | raw=${formatBytes(fullRawBytes).padStart(8)} -> br11=${formatBytes(fullBrBytes).padStart(8)} (-${fullPct}%) | wasmParse=${parseMs}ms`,
          );
        }

        totalNotes += pNotes;
        totalXrefs += pXrefs;
        totalChains += pChains;
        totalRaw += fullRawBytes;
        totalBr += fullBrBytes;
        totalGz += fullGzBytes;

        const pct = ((1 - fullBrBytes / Math.max(1, fullRawBytes)) * 100).toFixed(1);
        console.log(
          `  [PACK] ${spec.id.padEnd(32)} ${String(isSingle ? 1 : shardTexts.length).padStart(2)} file(s) | raw=${formatBytes(fullRawBytes).padStart(8)} -> br11=${formatBytes(fullBrBytes).padStart(8)} (-${pct}%)`,
        );

        const gMeta = fullLeafTextForGraph
          ? stagePackGraph(spec.id, fullLeafTextForGraph, uploadQueue)
          : {};

        catalogPacks.push({
          id: spec.id,
          category: spec.category,
          title: spec.title,
          shortTitle: spec.shortTitle,
          author: spec.author,
          by: spec.by,
          description: spec.description,
          license: spec.license,
          licenseUrl: spec.licenseUrl,
          ...(spec.quality ? { quality: spec.quality } : {}),
          ...(spec.qualityNote ? { qualityNote: spec.qualityNote } : {}),
          upstreamUrl: spec.upstreamUrl,
          kind: isSingle ? "single" : "sharded",
          notes: pNotes,
          xrefs: pXrefs,
          chains: pChains,
          rawBytes: fullRawBytes,
          brBytes: fullBrBytes,
          gzBytes: fullGzBytes,
          path: fullPath,
          sha256: fullSha,
          ...gMeta,
          ...(isSingle ? {} : { books: booksMap }),
        });
      }

      const catalog: LibraryCatalog = {
        version: 1,
        bucket,
        updatedAt: new Date().toISOString(),
        totals: {
          packs: catalogPacks.length,
          files: totalFiles,
          notes: totalNotes,
          xrefs: totalXrefs,
          chains: totalChains,
          rawBytes: totalRaw,
          brBytes: totalBr,
          gzBytes: totalGz,
        },
        packs: catalogPacks,
      };

      const catalogRaw = Buffer.from(`${JSON.stringify(catalog)}\n`, "utf8");
      const catalogBr = compressBrotli11Text(catalogRaw);
      const catalogGz = compressGzip9Deterministic(catalogRaw);
      const catRawPath = path.join(stageDir, "catalog.json");
      const catBrPath = path.join(stageDir, "catalog.json.br");
      const catGzPath = path.join(stageDir, "catalog.json.gz");
      fs.writeFileSync(catRawPath, catalogRaw);
      fs.writeFileSync(catBrPath, catalogBr);
      fs.writeFileSync(catGzPath, catalogGz);
      uploadQueue.push({
        key: "catalog.json.br",
        filePath: catBrPath,
        contentType: "application/json; charset=utf-8",
        sha256: crypto.createHash("sha256").update(catalogBr).digest("hex"),
      });
      uploadQueue.push({
        key: "catalog.json.gz",
        filePath: catGzPath,
        contentType: "application/json; charset=utf-8",
        sha256: crypto.createHash("sha256").update(catalogGz).digest("hex"),
      });

      const savingsPct = ((1 - totalBr / Math.max(1, totalRaw)) * 100).toFixed(1);
      console.log(
        `\nCatalog ready from ${GH_LIBRARY_REPO}: ${catalogPacks.length} packs, ${totalFiles} .leaf files | ` +
          `raw=${formatBytes(totalRaw)} -> br11=${formatBytes(totalBr)} (-${savingsPct}%), gz9=${formatBytes(totalGz)} | ` +
          `catalog.json=${formatBytes(catalogRaw.length)} -> ${formatBytes(catalogBr.length)} br11`,
      );

      if (buildOnly) {
        console.log(`--build-only set; staged ${uploadQueue.length} objects in ${stageDir}.`);
        return;
      }

      await uploadR2Queue(bucket, uploadQueue, catalog, hashCachePath, forceUpload);
      console.log(`\nPublished Open .leaf Library from ${GH_LIBRARY_REPO} to R2 bucket '${bucket}' cleanly.`);
      return;
    } finally {
      if (tempCloneDir) fs.rmSync(tempCloneDir, { recursive: true, force: true });
    }
  }

  // 1b. Legacy scraper path (--from-pipes / --skip-export): Run pipe:leaf for LIBRARY_SPECS
  if (!skipExport) {
    console.log(`Exporting ${LIBRARY_SPECS.length} curated library packs into ${leafDir}...`);
    for (const spec of LIBRARY_SPECS) {
      const label = `${spec.id} (${spec.pipeArgs.join(" ")})`;
      const t0 = Date.now();
      const proc = Bun.spawnSync(["bun", "run", "scripts/pipe-commentaries.ts", ...spec.pipeArgs], {
        cwd: root,
        stdout: "pipe",
        stderr: "inherit",
      });
      if (proc.exitCode !== 0) {
        throw new Error(`pipe-commentaries failed for ${label} (exit ${proc.exitCode})`);
      }
      const out = proc.stdout.toString("utf8").trim().split("\n").slice(-2).join(" | ");
      console.log(`  [${((Date.now() - t0) / 1000).toFixed(1)}s] ${spec.id}: ${out}`);
    }
  }

  // 2. Read manifest & compress every .leaf file (Brotli-11 text LGWIN=24 + Gzip-9)
  await initInterleafWasm();
  const canonicalOrder = new Map<string, number>();
  getBooksCatalog().forEach((b, idx) => canonicalOrder.set(b.code, idx));

  const manifestPath = path.join(leafDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${manifestPath}. Run without --skip-export first.`);
  }
  const pipeManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as PipeManifest;
  fs.mkdirSync(stageDir, { recursive: true });

  const uploadQueue: Array<{ key: string; filePath: string; contentType: string; sha256: string }> = [];
  const catalogPacks: CatalogPack[] = [];

  let totalFiles = 0;
  let totalNotes = 0;
  let totalXrefs = 0;
  let totalChains = 0;
  let totalRaw = 0;
  let totalBr = 0;
  let totalGz = 0;

  console.log(`\nCompressing library with Brotli-11 (TEXT, LGWIN=24) + deterministic Gzip-9...`);
  for (const spec of LIBRARY_SPECS) {
    const rec = pipeManifest.packs[spec.manifestKey];
    if (!rec || rec.files.length === 0) {
      console.warn(`  [SKIP] ${spec.id} (not found in manifest under '${spec.manifestKey}')`);
      continue;
    }

    let pNotes = 0;
    let pXrefs = 0;
    let pChains = 0;
    let pRaw = 0;
    let pBr = 0;
    let pGz = 0;

    const booksMap: Record<string, CatalogBookShard> = {};
    const shardTexts: Array<{ bookCode: string; rawText: string }> = [];
    let singlePath: string | undefined;
    let singleSha: string | undefined;

    for (const f of rec.files) {
      const absLeaf = path.join(leafDir, f.path);
      const rawBuf = fs.readFileSync(absLeaf);
      const rawSha = crypto.createHash("sha256").update(rawBuf).digest("hex");
      const brBuf = compressBrotli11Text(rawBuf);
      const gzBuf = compressGzip9Deterministic(rawBuf);

      const brStage = path.join(stageDir, `${f.path}.br`);
      const gzStage = path.join(stageDir, `${f.path}.gz`);
      fs.mkdirSync(path.dirname(brStage), { recursive: true });
      fs.writeFileSync(brStage, brBuf);
      fs.writeFileSync(gzStage, gzBuf);

      uploadQueue.push({
        key: `${f.path}.br`,
        filePath: brStage,
        contentType: "text/plain; charset=utf-8",
        sha256: crypto.createHash("sha256").update(brBuf).digest("hex"),
      });
      uploadQueue.push({
        key: `${f.path}.gz`,
        filePath: gzStage,
        contentType: "text/plain; charset=utf-8",
        sha256: crypto.createHash("sha256").update(gzBuf).digest("hex"),
      });

      pNotes += f.notes;
      pXrefs += f.xrefs;
      pChains += f.chains;
      pRaw += rawBuf.length;
      pBr += brBuf.length;
      pGz += gzBuf.length;
      totalFiles++;

      if (spec.preferredKind === "single" && rec.files.length === 1) {
        singlePath = f.path;
        singleSha = rawSha;
      } else {
        const bookCode = path.basename(f.path, ".leaf").toUpperCase();
        shardTexts.push({ bookCode, rawText: rawBuf.toString("utf8") });
        booksMap[bookCode] = {
          path: f.path,
          notes: f.notes,
          xrefs: f.xrefs,
          chains: f.chains,
          rawBytes: rawBuf.length,
          brBytes: brBuf.length,
          gzBytes: gzBuf.length,
          sha256: rawSha,
        };
      }
    }

    const isSingle = Boolean(singlePath);
    let fullPath = singlePath;
    let fullSha = singleSha;
    let fullRawBytes = pRaw;
    let fullBrBytes = pBr;
    let fullGzBytes = pGz;
    let fullLeafTextForGraph = isSingle && singlePath ? fs.readFileSync(path.join(leafDir, singlePath), "utf8") : "";

    // For sharded packs, also assemble, Rust-verify, and compress a single complete whole-work .leaf
    if (!isSingle && shardTexts.length > 0) {
      shardTexts.sort(
        (a, b) =>
          (canonicalOrder.get(a.bookCode) ?? 999) - (canonicalOrder.get(b.bookCode) ?? 999) ||
          a.bookCode.localeCompare(b.bookCode),
      );
      const fullText = assembleFullPackLeaf(rec, shardTexts);
      fullLeafTextForGraph = fullText;
      const tParse = Date.now();
      const parsed = parseDocument(fullText);
      const parseMs = Date.now() - tParse;
      const errCount = parsed.diagnostics.filter((d) => d.severity === "error").length;
      if (errCount > 0) {
        throw new Error(`Assembled full .leaf for '${spec.id}' has ${errCount} parse error(s)!`);
      }

      const relFullPath = `${spec.manifestKey}.leaf`;
      const absFullLeaf = path.join(leafDir, relFullPath);
      const fullRawBuf = Buffer.from(fullText, "utf8");
      fs.mkdirSync(path.dirname(absFullLeaf), { recursive: true });
      fs.writeFileSync(absFullLeaf, fullRawBuf);

      const fullBrBuf = compressBrotli11Text(fullRawBuf);
      const fullGzBuf = compressGzip9Deterministic(fullRawBuf);
      const fullBrStage = path.join(stageDir, `${relFullPath}.br`);
      const fullGzStage = path.join(stageDir, `${relFullPath}.gz`);
      fs.mkdirSync(path.dirname(fullBrStage), { recursive: true });
      fs.writeFileSync(fullBrStage, fullBrBuf);
      fs.writeFileSync(fullGzStage, fullGzBuf);

      uploadQueue.push({
        key: `${relFullPath}.br`,
        filePath: fullBrStage,
        contentType: "text/plain; charset=utf-8",
        sha256: crypto.createHash("sha256").update(fullBrBuf).digest("hex"),
      });
      uploadQueue.push({
        key: `${relFullPath}.gz`,
        filePath: fullGzStage,
        contentType: "text/plain; charset=utf-8",
        sha256: crypto.createHash("sha256").update(fullGzBuf).digest("hex"),
      });

      fullPath = relFullPath;
      fullSha = crypto.createHash("sha256").update(fullRawBuf).digest("hex");
      fullRawBytes = fullRawBuf.length;
      fullBrBytes = fullBrBuf.length;
      fullGzBytes = fullGzBuf.length;
      totalFiles++;

      const fullPct = ((1 - fullBrBytes / Math.max(1, fullRawBytes)) * 100).toFixed(1);
      console.log(
        `  [FULL] ${relFullPath.padEnd(32)} ${String(shardTexts.length).padStart(2)} books  | raw=${formatBytes(fullRawBytes).padStart(8)} -> br11=${formatBytes(fullBrBytes).padStart(8)} (-${fullPct}%) | wasmParse=${parseMs}ms`,
      );
    }

    totalNotes += pNotes;
    totalXrefs += pXrefs;
    totalChains += pChains;
    totalRaw += fullRawBytes;
    totalBr += fullBrBytes;
    totalGz += fullGzBytes;

    const pct = ((1 - fullBrBytes / Math.max(1, fullRawBytes)) * 100).toFixed(1);
    console.log(
      `  [PACK] ${spec.id.padEnd(32)} ${String(rec.files.length).padStart(2)} file(s) | raw=${formatBytes(fullRawBytes).padStart(8)} -> br11=${formatBytes(fullBrBytes).padStart(8)} (-${pct}%)`,
    );

    const gMeta = fullLeafTextForGraph
      ? stagePackGraph(spec.id, fullLeafTextForGraph, uploadQueue)
      : {};

    catalogPacks.push({
      id: spec.id,
      category: spec.category,
      title: rec.title,
      shortTitle: spec.shortTitle,
      author: spec.author,
      by: rec.by,
      description: spec.description,
      license: rec.license,
      licenseUrl: rec.licenseUrl,
      upstreamUrl: rec.upstreamUrl,
      kind: isSingle ? "single" : "sharded",
      notes: pNotes,
      xrefs: pXrefs,
      chains: pChains,
      rawBytes: fullRawBytes,
      brBytes: fullBrBytes,
      gzBytes: fullGzBytes,
      path: fullPath,
      sha256: fullSha,
      ...gMeta,
      ...(isSingle ? {} : { books: booksMap }),
    });
  }

  const catalog: LibraryCatalog = {
    version: 1,
    bucket,
    updatedAt: new Date().toISOString(),
    totals: {
      packs: catalogPacks.length,
      files: totalFiles,
      notes: totalNotes,
      xrefs: totalXrefs,
      chains: totalChains,
      rawBytes: totalRaw,
      brBytes: totalBr,
      gzBytes: totalGz,
    },
    packs: catalogPacks,
  };

  const catalogRaw = Buffer.from(`${JSON.stringify(catalog)}\n`, "utf8");
  const catalogBr = compressBrotli11Text(catalogRaw);
  const catalogGz = compressGzip9Deterministic(catalogRaw);

  const catRawPath = path.join(stageDir, "catalog.json");
  const catBrPath = path.join(stageDir, "catalog.json.br");
  const catGzPath = path.join(stageDir, "catalog.json.gz");
  fs.writeFileSync(catRawPath, catalogRaw);
  fs.writeFileSync(catBrPath, catalogBr);
  fs.writeFileSync(catGzPath, catalogGz);

  uploadQueue.push({
    key: "catalog.json.br",
    filePath: catBrPath,
    contentType: "application/json; charset=utf-8",
    sha256: crypto.createHash("sha256").update(catalogBr).digest("hex"),
  });
  uploadQueue.push({
    key: "catalog.json.gz",
    filePath: catGzPath,
    contentType: "application/json; charset=utf-8",
    sha256: crypto.createHash("sha256").update(catalogGz).digest("hex"),
  });

  const savingsPct = ((1 - totalBr / Math.max(1, totalRaw)) * 100).toFixed(1);
  console.log(
    `\nCatalog ready: ${catalogPacks.length} packs, ${totalFiles} .leaf files | ` +
      `raw=${formatBytes(totalRaw)} -> br11=${formatBytes(totalBr)} (-${savingsPct}%), gz9=${formatBytes(totalGz)} | ` +
      `catalog.json=${formatBytes(catalogRaw.length)} -> ${formatBytes(catalogBr.length)} br11`,
  );

  if (buildOnly) {
    console.log(`--build-only set; staged ${uploadQueue.length} objects in ${stageDir}.`);
    return;
  }

  // 3. Incremental parallel upload to Cloudflare R2
  await uploadR2Queue(bucket, uploadQueue, catalog, hashCachePath, forceUpload);
  console.log(`\nPublished Open .leaf Library to R2 bucket '${bucket}' cleanly.`);
}

main().catch((err) => {
  console.error(`pipe:publish error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
