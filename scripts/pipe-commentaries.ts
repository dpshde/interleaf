#!/usr/bin/env bun
/**
 * Interleaf Commentary & Theology `.leaf` Export Pipeline
 *
 * Fetches open-licensed / public-domain commentaries, confessions, translation notes,
 * and patristic databases, runs them through Interleaf's single-source-of-truth Rust
 * `interleaf-import` + `interleaf-core` WASM engine, verifies 0 diagnostics and
 * byte-for-byte `formatDocument` idempotence on every emitted file, and writes clean
 * `.leaf` layers + `manifest.json` into `exports/leaf/` (gitignored).
 *
 * Usage:
 *   mise run pipe:leaf -- list
 *   mise run pipe:leaf -- starter
 *   mise run pipe:leaf -- helloao geneva tyndale catena quotingpassages
 *   mise run pipe:leaf -- helloao john-calvin --shard=book --book=ROM
 *   mise run pipe:leaf -- creeds westminster_confession_of_faith heidelberg_catechism
 *   mise run pipe:leaf -- creeds all
 *   mise run pipe:leaf -- unfoldingword ROM PHM
 *   mise run pipe:leaf -- patristic PHM JUD
 *   mise run pipe:leaf -- file ./path/to/export.json --format=patristic
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseRef } from "../src/core/bible";
import { formatDocument } from "../src/core/format";
import { decodeIlpackRaw } from "../src/core/ilpack";
import { importToLeaf, type ImportFormat, type ImportOptions } from "../src/core/importers";
import { extractBookScript, parseDocument } from "../src/core/parser";
import { getBooksCatalog, initInterleafWasm } from "../src/core/wasm-bridge";
import { combineDocumentsToSource, type LeafSourceFile } from "../src/core/workspace";

// Cached KJV + BSB canonical verse lookup for Rust's zero-verse-leak commentary scrubber
let cachedVersesByBook: Map<string, Record<string, string[]>> | null = null;
let cachedAllVerses: Record<string, string[]> | null = null;

function ensureReferenceVersesLoaded(): void {
  if (cachedVersesByBook && cachedAllVerses) return;
  cachedVersesByBook = new Map();
  cachedAllVerses = {};
  const packPath = path.resolve(process.cwd(), "public/data/corpus-web.ilpack.br");
  if (!fs.existsSync(packPath)) return;
  try {
    const raw = zlib.brotliDecompressSync(fs.readFileSync(packPath));
    const decoded = decodeIlpackRaw(new Uint8Array(raw));
    for (const v of decoded.verses) {
      const texts: string[] = [];
      if (v.text.KJV) texts.push(v.text.KJV);
      if (v.text.BSB) texts.push(v.text.BSB);
      if (texts.length === 0) continue;
      cachedAllVerses[v.ref] = texts;
      let bkMap = cachedVersesByBook.get(v.book);
      if (!bkMap) {
        bkMap = {};
        cachedVersesByBook.set(v.book, bkMap);
      }
      bkMap[v.ref] = texts;
    }
  } catch {
    // Fallback cleanly if ilpack isn't present in a standalone checkout
  }
}

function getReferenceVersesForBook(bookCode: string): Record<string, string[]> | undefined {
  ensureReferenceVersesLoaded();
  return cachedVersesByBook?.get(bookCode.toUpperCase());
}

function getReferenceVersesForBooks(bookCodes: readonly string[]): Record<string, string[]> | undefined {
  ensureReferenceVersesLoaded();
  if (!cachedVersesByBook) return undefined;
  const out: Record<string, string[]> = {};
  for (const code of bookCodes) {
    const m = cachedVersesByBook.get(code.toUpperCase());
    if (m) Object.assign(out, m);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const HELLOAO_BASE = "https://bible.helloao.org";
const CREEDS_API = "https://api.github.com/repos/NonlinearFruit/Creeds.json/contents/creeds";
const CREEDS_RAW = "https://raw.githubusercontent.com/NonlinearFruit/Creeds.json/master/creeds";
const UTN_RAW = "https://git.door43.org/unfoldingWord/en_tn/raw/branch/master";
const PATRISTIC_API = "https://api.github.com/repos/neuu-org/bible-commentaries-dataset/contents/data/01_cleaned/catena_bible";

/** Proof-texted confessions & catechisms verified in NonlinearFruit/Creeds.json. */
const DEFAULT_PROOF_CREEDS = [
  "westminster_confession_of_faith",
  "heidelberg_catechism",
  "westminster_larger_catechism",
  "1695_baptist_catechism",
  "keachs_catechism",
  "puritan_catechism",
  "first_confession_of_basel",
  "christ_hymn_of_colossians",
  "christ_hymn_of_philippians",
  "christian_shema",
  "confession_of_peter",
  "shema_yisrael",
] as const;

/** Auto-shard threshold (bytes of raw upstream payload per pack). */
const AUTO_SHARD_BYTES = 4 * 1024 * 1024;

type ShardMode = "auto" | "single" | "book";

interface CliFlags {
  outDir: string;
  cacheDir: string;
  noCache: boolean;
  shard: ShardMode;
  books: Set<string>;
  extraTags: string[];
  format?: ImportFormat;
  by?: string;
  title?: string;
  input?: string;
  minVotes: number;
  strict: boolean;
  json: boolean;
}

interface ExportedFileRecord {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly marks: number;
  readonly notes: number;
  readonly xrefs: number;
  readonly reads: number;
  readonly chains: number;
  readonly errors: number;
  readonly warnings: number;
  readonly idempotent: boolean;
}

interface ExportedPackRecord {
  readonly id: string;
  readonly pipe: "helloao" | "ccel" | "creeds" | "unfoldingword" | "patristic" | "tsk" | "andcross" | "file";
  readonly title: string;
  readonly by: string;
  readonly license: string;
  readonly licenseUrl: string | null;
  readonly upstreamUrl: string;
  readonly exportedAt: string;
  readonly skipped: number;
  readonly importerWarnings: number;
  readonly files: ExportedFileRecord[];
}

interface Manifest {
  readonly generator: "interleaf-pipe-commentaries";
  readonly updatedAt: string;
  readonly packs: Record<string, ExportedPackRecord>;
}

interface HelloAoCommentaryMeta {
  readonly id: string;
  readonly name: string;
  readonly englishName?: string;
  readonly language?: string;
  readonly website?: string;
  readonly licenseUrl?: string | null;
  readonly licenseNotes?: string | null;
  readonly numberOfBooks?: number;
  readonly totalNumberOfChapters?: number;
  readonly totalNumberOfVerses?: number;
}

interface HelloAoBookSimple {
  readonly id: string;
  readonly name: string;
  readonly commonName?: string;
  readonly introduction?: string;
  readonly chapters?: unknown[];
}

interface HelloAoCompleteSimple {
  readonly commentary: HelloAoCommentaryMeta;
  readonly books: HelloAoBookSimple[];
}

interface GitHubContentItem {
  readonly name: string;
  readonly path: string;
  readonly type: "file" | "dir";
  readonly url: string;
  readonly download_url: string | null;
}

// ---------- CLI argument parsing ----------

function printHelp(): void {
  console.log(`Interleaf Commentary & Theology .leaf Export Pipeline

Usage:
  mise run pipe:leaf -- <command> [targets...] [flags]

Commands:
  list                          Show available HelloAO, Creeds, unfoldingWord, and Patristic targets
  starter                       Export curated starter set (Geneva, Tyndale OSN, Catena Aurea,
                                QuotingPassages, Westminster Confession, Heidelberg Catechism,
                                unfoldingWord PHM, Patristic PHM)
  helloao <id...|all>           Export one, several, or all 26 HelloAO commentaries
  ccel <slug...>                Export native CCEL ThML XML commentaries (john-calvin, matthew-henry, john-wesley, catena, luther)
  andcross <slug...|all>        Export CC0/PD datasets from andcross-studio/open-library (treasury-of-david, haydock, barnes-nt, ante-nicene-citations, hymns, catechism-refs)
  creeds <slug...|all>          Export Creeds.json confessions/catechisms with Scripture proof-texts
  unfoldingword <BOOK...|all>   Export unfoldingWord Translation Notes (USFM book codes, e.g. ROM PHM)
  patristic <BOOK...>           Export Patristic commentaries (neuu-org/bible-commentaries-dataset)
  tsk                           Export OpenBible.info / TSK voted cross-references (CC-BY 4.0)
  file <path>                   Convert a local raw commentary/creed/TSV/TOML file into clean .leaf

Flags:
  --out=<dir>                   Output directory (default: exports/leaf)
  --cache=<dir>                 HTTP download cache directory (default: exports/.cache)
  --no-cache                    Bypass cached downloads and re-fetch upstream
  --shard=auto|single|book      Output granularity (default: auto; shards >4 MB packs per book)
  --book=ROM,JHN                Filter to specific canonical USFM book codes (comma-separated)
  --tag=#tag1,#tag2             Attach extra #tags to every emitted artifact
  --format=<fmt>                Explicit interleaf-import format for 'file' command
  --input=<path>                Local TSV input path for 'tsk' (skips download)
  --min-votes=<n>               Minimum vote threshold for 'tsk' (default: 10)
  --by=<actor>                  Override header actor (e.g. source:my-pack)
  --title=<string>              Override document title
  --strict                      Fail on any parser warning (in addition to errors & idempotence)
  --json                        Emit machine-readable JSON summary to stdout
`);
}

function parseCli(argv: string[]): { command: string; targets: string[]; flags: CliFlags } {
  const positionals: string[] = [];
  const flags: CliFlags = {
    outDir: path.resolve(process.cwd(), "exports/leaf"),
    cacheDir: path.resolve(process.cwd(), "exports/.cache"),
    noCache: false,
    shard: "auto",
    books: new Set<string>(),
    extraTags: [],
    minVotes: 10,
    strict: false,
    json: false,
  };

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    } else if (arg === "--no-cache") {
      flags.noCache = true;
    } else if (arg === "--strict") {
      flags.strict = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg.startsWith("--out=")) {
      flags.outDir = path.resolve(process.cwd(), arg.slice("--out=".length));
    } else if (arg.startsWith("--cache=")) {
      flags.cacheDir = path.resolve(process.cwd(), arg.slice("--cache=".length));
    } else if (arg.startsWith("--shard=")) {
      const m = arg.slice("--shard=".length);
      if (m !== "auto" && m !== "single" && m !== "book") {
        throw new Error(`Invalid --shard mode '${m}' (expected auto|single|book).`);
      }
      flags.shard = m;
    } else if (arg.startsWith("--book=")) {
      for (const raw of arg.slice("--book=".length).split(",")) {
        const t = raw.trim();
        if (!t) continue;
        const parsed = parseRef(t);
        if (!parsed) {
          throw new Error(`Invalid USFM book code in --book: '${t}'`);
        }
        flags.books.add(parsed.book);
      }
    } else if (arg.startsWith("--tag=")) {
      for (const t of arg.slice("--tag=".length).split(",")) {
        if (t.trim()) flags.extraTags.push(t.trim());
      }
    } else if (arg.startsWith("--format=")) {
      flags.format = arg.slice("--format=".length) as ImportFormat;
    } else if (arg.startsWith("--input=")) {
      flags.input = path.resolve(process.cwd(), arg.slice("--input=".length));
    } else if (arg.startsWith("--min-votes=")) {
      const n = Number(arg.slice("--min-votes=".length));
      if (!Number.isInteger(n) || n < 0) {
        throw new Error(`Invalid --min-votes value '${arg.slice("--min-votes=".length)}' (expected integer >= 0).`);
      }
      flags.minVotes = n;
    } else if (arg.startsWith("--by=")) {
      flags.by = arg.slice("--by=".length);
    } else if (arg.startsWith("--title=")) {
      flags.title = arg.slice("--title=".length);
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag '${arg}'. Run with --help for usage.`);
    } else {
      positionals.push(arg);
    }
  }

  const command = positionals[0] ?? "help";
  const targets = positionals.slice(1);
  return { command, targets, flags };
}

// ---------- Cached HTTP fetcher ----------

function cacheKeyPath(cacheDir: string, url: string): string {
  const hash = crypto.createHash("sha256").update(url).digest("hex").slice(0, 24);
  const safeSlug = url
    .replace(/^https?:\/\//, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .slice(0, 72);
  return path.join(cacheDir, `${safeSlug}_${hash}.cache`);
}

async function fetchText(url: string, flags: CliFlags): Promise<string> {
  const cpath = cacheKeyPath(flags.cacheDir, url);
  if (!flags.noCache && fs.existsSync(cpath)) {
    return fs.readFileSync(cpath, "utf8");
  }

  const headers: Record<string, string> = {
    "User-Agent": "interleaf-pipe/0.1 (+https://interleaf.bible)",
    Accept: "application/json, text/plain, */*",
  };
  if (url.includes("api.github.com") && process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  let lastErr: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { headers });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
      }
      const text = await res.text();
      fs.mkdirSync(flags.cacheDir, { recursive: true });
      fs.writeFileSync(cpath, text, "utf8");
      return text;
    } catch (err) {
      lastErr = err;
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 600));
      }
    }
  }
  throw lastErr;
}

async function fetchJson<T>(url: string, flags: CliFlags): Promise<T> {
  const text = await fetchText(url, flags);
  return JSON.parse(text) as T;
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

// ---------- Validation, formatting, and writing ----------

function attachProvenanceHeader(
  leafSource: string,
  meta: { sourceName: string; upstreamUrl: string; license: string; licenseUrl?: string | null },
): string {
  const commentLines = [
    `# Source: ${meta.sourceName}`,
    `# Upstream: ${meta.upstreamUrl}`,
    meta.licenseUrl
      ? `# License: ${meta.license} (${meta.licenseUrl})`
      : `# License: ${meta.license}`,
  ];
  return `${commentLines.join("\n")}\n${leafSource}`;
}

function validateAndWriteLeaf(
  outDir: string,
  relPath: string,
  rawLeaf: string,
  provenance: { sourceName: string; upstreamUrl: string; license: string; licenseUrl?: string | null },
  strict: boolean,
): ExportedFileRecord {
  const withHeader = attachProvenanceHeader(rawLeaf, provenance);
  const formatted = formatDocument(withHeader);
  const reformatted = formatDocument(formatted);
  const idempotent = formatted === reformatted;

  const doc = parseDocument(formatted);
  const errors = doc.diagnostics.filter((d) => d.severity === "error");
  const warnings = doc.diagnostics.filter((d) => d.severity === "warning");

  if (errors.length > 0) {
    const sample = errors
      .slice(0, 5)
      .map((e) => `L${e.line} [${e.code}] ${e.message}`)
      .join("; ");
    throw new Error(`Validation failed for ${relPath} (${errors.length} error(s)): ${sample}`);
  }
  if (!idempotent) {
    throw new Error(`Formatter idempotence failed for ${relPath}: fmt(fmt(x)) !== fmt(x)`);
  }
  if (strict && warnings.length > 0) {
    const sample = warnings
      .slice(0, 5)
      .map((w) => `L${w.line} [${w.code}] ${w.message}`)
      .join("; ");
    throw new Error(`Strict validation failed for ${relPath} (${warnings.length} warning(s)): ${sample}`);
  }

  const absPath = path.join(outDir, relPath);
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, formatted, "utf8");

  let marks = 0;
  let notes = 0;
  let xrefs = 0;
  let reads = 0;
  for (const a of doc.artifacts) {
    if (a.kind === "mark") marks++;
    else if (a.kind === "note") notes++;
    else if (a.kind === "xref") xrefs++;
    else if (a.kind === "read") reads++;
  }

  const bytes = Buffer.byteLength(formatted, "utf8");
  const sha256 = crypto.createHash("sha256").update(formatted).digest("hex");

  return {
    path: relPath,
    bytes,
    sha256,
    marks,
    notes,
    xrefs,
    reads,
    chains: doc.chains.length,
    errors: errors.length,
    warnings: warnings.length,
    idempotent,
  };
}

function updateManifest(outDir: string, records: readonly ExportedPackRecord[]): void {
  const manifestPath = path.join(outDir, "manifest.json");
  let existing: Record<string, ExportedPackRecord> = {};
  if (fs.existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as Manifest;
      if (parsed && parsed.packs && typeof parsed.packs === "object") {
        existing = { ...parsed.packs };
      }
    } catch {
      existing = {};
    }
  }
  for (const rec of records) {
    existing[rec.id] = rec;
  }
  const sortedPacks: Record<string, ExportedPackRecord> = {};
  for (const key of Object.keys(existing).sort()) {
    sortedPacks[key] = existing[key];
  }
  const manifest: Manifest = {
    generator: "interleaf-pipe-commentaries",
    updatedAt: new Date().toISOString(),
    packs: sortedPacks,
  };
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

// ---------- Pipe 1: HelloAO (`bible.helloao.org`) ----------

async function fetchHelloAoCatalog(flags: CliFlags): Promise<HelloAoCommentaryMeta[]> {
  const data = await fetchJson<{ commentaries: HelloAoCommentaryMeta[] }>(
    `${HELLOAO_BASE}/api/available_commentaries.json`,
    flags,
  );
  return data.commentaries ?? [];
}

function inferHelloAoLicense(meta: HelloAoCommentaryMeta): string {
  const url = (meta.licenseUrl ?? "").toLowerCase();
  if (url.includes("by-sa/4.0")) return "CC BY-SA 4.0";
  if (url.includes("by/4.0")) return "CC BY 4.0";
  if (url.includes("publicdomain")) return "Public Domain";
  if (meta.licenseNotes?.toLowerCase().includes("public domain")) return "Public Domain";
  return "Public Domain / Open (see upstream licenseUrl)";
}

async function runHelloAoPipe(targets: string[], flags: CliFlags): Promise<ExportedPackRecord[]> {
  const catalog = await fetchHelloAoCatalog(flags);
  const byId = new Map(catalog.map((c) => [c.id, c]));

  const ids =
    targets.length === 0 || targets.includes("all")
      ? catalog.map((c) => c.id)
      : targets;

  const records: ExportedPackRecord[] = [];
  for (const id of ids) {
    const meta = byId.get(id);
    if (!meta) {
      throw new Error(`Unknown HelloAO commentary '${id}'. Run 'list' to see available IDs.`);
    }

    const upstreamUrl = `${HELLOAO_BASE}/api/c/${id}/complete.simple.json`;
    const license = inferHelloAoLicense(meta);
    const packId = `helloao/${id}`;
    const files: ExportedFileRecord[] = [];
    let totalSkipped = 0;
    let totalWarnings = 0;
    let resolvedBy = flags.by ?? `source:${id}`;
    const baseTitle = flags.title ?? meta.name;

    // Fast targeted fetch if --book filter is specified: fetch per-chapter endpoints directly
    // so exporting 1 book from a 30 MB commentary never downloads the whole Bible.
    if (flags.books.size > 0) {
      const booksMeta = await fetchJson<{
        books: Array<{ id: string; name: string; numberOfChapters: number; firstChapterNumber?: number }>;
      }>(`${HELLOAO_BASE}/api/c/${id}/books.json`, flags);

      const selectedBooks = booksMeta.books.filter((b) => {
        const parsed = parseRef(b.id);
        return parsed ? flags.books.has(parsed.book) : false;
      });
      const perBookLeafs: Array<{ code: string; name: string; source: string }> = [];

      for (const bk of selectedBooks) {
        const bookCode = parseRef(bk.id)!.book;
        const startCh = bk.firstChapterNumber ?? 1;
        const chNums = Array.from({ length: bk.numberOfChapters }, (_, idx) => startCh + idx);
        const chapterPayloads = await mapConcurrent(chNums, 8, async (chNum) => {
          try {
            const raw = await fetchText(`${HELLOAO_BASE}/api/c/${id}/${bk.id}/${chNum}.json`, flags);
            return { chNum, raw };
          } catch {
            return null;
          }
        });
        const chapterLeafs: LeafSourceFile[] = [];
        for (const item of chapterPayloads) {
          if (!item) continue;
          const res = importToLeaf(item.raw, {
            format: "helloao",
            by: flags.by,
            title: `${baseTitle} — ${bk.name}`,
            extraTags: flags.extraTags,
            referenceVerses: getReferenceVersesForBook(bookCode),
          });
          totalSkipped += res.skipped;
          totalWarnings += res.warnings.length;
          if (res.importedNotes + res.importedXrefs + res.importedMarks > 0) {
            chapterLeafs.push({ name: `${bookCode}_${item.chNum}.leaf`, source: res.source });
            const parsedHeader = parseDocument(res.source).header;
            if (parsedHeader.by) resolvedBy = parsedHeader.by;
          }
        }
        if (chapterLeafs.length === 0) continue;
        const combined = combineDocumentsToSource(chapterLeafs, {
          title: `${baseTitle} — ${bk.name}`,
          by: resolvedBy,
          dedupe: true,
          order: "canonical",
        });
        perBookLeafs.push({ code: bookCode, name: bk.name, source: combined.source });
      }

      const useShards = flags.shard === "book" || (flags.shard === "auto" && perBookLeafs.length > 1);
      if (useShards) {
        for (const item of perBookLeafs) {
          files.push(
            validateAndWriteLeaf(
              flags.outDir,
              `helloao/${id}/${item.code}.leaf`,
              item.source,
              { sourceName: `${baseTitle} (${item.name})`, upstreamUrl, license, licenseUrl: meta.licenseUrl },
              flags.strict,
            ),
          );
        }
      } else if (perBookLeafs.length > 0) {
        const merged =
          perBookLeafs.length === 1
            ? perBookLeafs[0].source
            : combineDocumentsToSource(
                perBookLeafs.map((x) => ({ name: `${x.code}.leaf`, source: x.source })),
                { title: baseTitle, by: resolvedBy, dedupe: true, order: "canonical" },
              ).source;
        const suffix = perBookLeafs.length === 1 ? `-${perBookLeafs[0].code}` : "";
        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `helloao/${id}${suffix}.leaf`,
            merged,
            { sourceName: baseTitle, upstreamUrl, license, licenseUrl: meta.licenseUrl },
            flags.strict,
          ),
        );
      }
    } else {
      const rawText = await fetchText(upstreamUrl, flags);
      const rawBytes = Buffer.byteLength(rawText, "utf8");
      const shouldShard =
        flags.shard === "book" || (flags.shard === "auto" && rawBytes > AUTO_SHARD_BYTES);

      if (shouldShard) {
        const parsed = JSON.parse(rawText) as HelloAoCompleteSimple;
        for (const bk of parsed.books ?? []) {
          const bkRef = parseRef(bk.id);
          const bookCode = bkRef?.book ?? bk.id.toUpperCase();
          const slicePayload = JSON.stringify({ commentary: parsed.commentary, books: [bk] });
          const res = importToLeaf(slicePayload, {
            format: "helloao",
            by: flags.by,
            title: `${baseTitle} — ${bk.name || bookCode}`,
            extraTags: flags.extraTags,
            referenceVerses: getReferenceVersesForBook(bookCode),
          });
          totalSkipped += res.skipped;
          totalWarnings += res.warnings.length;
          if (res.importedNotes + res.importedXrefs + res.importedMarks === 0) continue;
          const parsedHeader = parseDocument(res.source).header;
          if (parsedHeader.by) resolvedBy = parsedHeader.by;
          files.push(
            validateAndWriteLeaf(
              flags.outDir,
              `helloao/${id}/${bookCode}.leaf`,
              res.source,
              {
                sourceName: `${baseTitle} (${bk.name || bookCode})`,
                upstreamUrl,
                license,
                licenseUrl: meta.licenseUrl,
              },
              flags.strict,
            ),
          );
        }
      } else {
        const parsedSingle = JSON.parse(rawText) as HelloAoCompleteSimple;
        const singleBookCodes = (parsedSingle.books ?? [])
          .map((b) => parseRef(b.id)?.book ?? b.id.toUpperCase())
          .filter(Boolean);
        const res = importToLeaf(rawText, {
          format: "helloao",
          by: flags.by,
          title: baseTitle,
          extraTags: flags.extraTags,
          referenceVerses: getReferenceVersesForBooks(singleBookCodes),
        });
        totalSkipped += res.skipped;
        totalWarnings += res.warnings.length;
        const parsedHeader = parseDocument(res.source).header;
        if (parsedHeader.by) resolvedBy = parsedHeader.by;
        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `helloao/${id}.leaf`,
            res.source,
            { sourceName: baseTitle, upstreamUrl, license, licenseUrl: meta.licenseUrl },
            flags.strict,
          ),
        );
      }
    }

    records.push({
      id: packId,
      pipe: "helloao",
      title: baseTitle,
      by: resolvedBy,
      license,
      licenseUrl: meta.licenseUrl ?? null,
      upstreamUrl,
      exportedAt: new Date().toISOString(),
      skipped: totalSkipped,
      importerWarnings: totalWarnings,
      files,
    });
  }

  return records;
}

// ---------- Pipe 2: Creeds.json (`NonlinearFruit/Creeds.json`) ----------

function filterCreedJsonByBooks(rawJson: string, books: Set<string>): string {
  if (books.size === 0) return rawJson;
  const obj = JSON.parse(rawJson) as Record<string, unknown>;
  const keepRef = (r: string): boolean => {
    for (const part of r.split(/[;,]/)) {
      const firstToken = part.trim().split(/[-–—]/)[0]?.trim() ?? "";
      const parsed = parseRef(firstToken.replace(/\./g, " "));
      if (parsed && books.has(parsed.book)) return true;
    }
    return false;
  };
  const filterProofs = (node: Record<string, unknown>): void => {
    if (Array.isArray(node.Proofs)) {
      node.Proofs = (node.Proofs as Array<Record<string, unknown>>)
        .map((p) => {
          const refs = Array.isArray(p.References)
            ? (p.References as string[]).filter(keepRef)
            : [];
          return { ...p, References: refs };
        })
        .filter((p) => (p.References as string[]).length > 0);
    }
  };
  const data = obj.Data;
  if (Array.isArray(data)) {
    for (const item of data as Array<Record<string, unknown>>) {
      if (Array.isArray(item.Sections)) {
        for (const sec of item.Sections as Array<Record<string, unknown>>) {
          filterProofs(sec);
        }
      } else {
        filterProofs(item);
      }
    }
  } else if (data && typeof data === "object") {
    filterProofs(data as Record<string, unknown>);
  }
  return JSON.stringify(obj);
}

async function runCreedsPipe(targets: string[], flags: CliFlags): Promise<ExportedPackRecord[]> {
  const slugs =
    targets.length === 0 || targets.includes("all")
      ? [...DEFAULT_PROOF_CREEDS]
      : targets.map((t) => t.replace(/\.json$/i, ""));

  const records: ExportedPackRecord[] = [];
  for (const slug of slugs) {
    const upstreamUrl = `${CREEDS_RAW}/${slug}.json`;
    const raw = await fetchText(upstreamUrl, flags);
    const filtered = filterCreedJsonByBooks(raw, flags.books);
    const metaObj = (JSON.parse(raw) as { Metadata?: { Title?: string; SourceAttribution?: string; SourceUrl?: string } })
      .Metadata;

    const res = importToLeaf(filtered, {
      format: "creeds",
      filename: `${slug}.json`,
      by: flags.by,
      title: flags.title,
      extraTags: flags.extraTags,
    });

    const doc = parseDocument(res.source);
    const title = flags.title ?? doc.header.title ?? metaObj?.Title ?? slug;
    const resolvedBy = doc.header.by ?? flags.by ?? `source:${slug}`;
    const license = metaObj?.SourceAttribution || "Public Domain";

    const files: ExportedFileRecord[] = [];
    if (res.importedNotes > 0 || doc.chains.length > 0) {
      files.push(
        validateAndWriteLeaf(
          flags.outDir,
          `creeds/${slug}.leaf`,
          res.source,
          {
            sourceName: `${title} (NonlinearFruit/Creeds.json)`,
            upstreamUrl,
            license,
            licenseUrl: metaObj?.SourceUrl ?? "https://github.com/NonlinearFruit/Creeds.json",
          },
          flags.strict,
        ),
      );
    }

    records.push({
      id: `creeds/${slug}`,
      pipe: "creeds",
      title,
      by: resolvedBy,
      license,
      licenseUrl: metaObj?.SourceUrl ?? "https://github.com/NonlinearFruit/Creeds.json",
      upstreamUrl,
      exportedAt: new Date().toISOString(),
      skipped: res.skipped,
      importerWarnings: res.warnings.length,
      files,
    });
  }
  return records;
}

// ---------- Pipe 3: unfoldingWord Translation Notes (`unfoldingWord/en_tn`) ----------

async function runUnfoldingWordPipe(targets: string[], flags: CliFlags): Promise<ExportedPackRecord[]> {
  const catalog = getBooksCatalog().filter((b) => b.testament !== "DC");
  let bookCodes: string[];
  if (targets.includes("all")) {
    bookCodes = catalog.map((b) => b.code);
  } else {
    const rawTargets = targets.length > 0 ? targets : [...flags.books];
    if (rawTargets.length === 0) {
      throw new Error("Specify USFM book codes (e.g. ROM PHM) or 'all' for unfoldingword.");
    }
    bookCodes = rawTargets.map((t) => {
      const p = parseRef(t);
      if (!p) throw new Error(`Invalid USFM book code '${t}'.`);
      return p.book;
    });
  }

  const perBook = await mapConcurrent(bookCodes, 6, async (code) => {
    const filename = `tn_${code}.tsv`;
    const url = `${UTN_RAW}/${filename}`;
    const tsv = await fetchText(url, flags);
    const res = importToLeaf(tsv, {
      format: "unfoldingword",
      filename,
      by: flags.by,
      title: flags.title,
      extraTags: flags.extraTags,
      referenceVerses: getReferenceVersesForBook(code),
    });
    return { code, url, res };
  });

  const license = "CC BY-SA 4.0";
  const licenseUrl = "https://creativecommons.org/licenses/by-sa/4.0/";
  const files: ExportedFileRecord[] = [];
  let totalSkipped = 0;
  let totalWarnings = 0;
  const resolvedBy = flags.by ?? "source:unfoldingword-tn";

  const shouldShard =
    flags.shard === "book" || (flags.shard === "auto" && perBook.length > 1);

  if (shouldShard) {
    for (const item of perBook) {
      totalSkipped += item.res.skipped;
      totalWarnings += item.res.warnings.length;
      if (item.res.importedNotes === 0) continue;
      files.push(
        validateAndWriteLeaf(
          flags.outDir,
          `unfoldingword/${item.code}.leaf`,
          item.res.source,
          {
            sourceName: `unfoldingWord Translation Notes (${item.code})`,
            upstreamUrl: item.url,
            license,
            licenseUrl,
          },
          flags.strict,
        ),
      );
    }
  } else {
    for (const item of perBook) {
      totalSkipped += item.res.skipped;
      totalWarnings += item.res.warnings.length;
    }
    const merged =
      perBook.length === 1
        ? perBook[0].res.source
        : combineDocumentsToSource(
            perBook.map((x) => ({ name: `${x.code}.leaf`, source: x.res.source })),
            {
              title: flags.title ?? "unfoldingWord Translation Notes",
              by: resolvedBy,
              dedupe: true,
              order: "canonical",
            },
          ).source;
    const outName =
      perBook.length === 1
        ? `unfoldingword/${perBook[0].code}.leaf`
        : "unfoldingword/en_tn.leaf";
    files.push(
      validateAndWriteLeaf(
        flags.outDir,
        outName,
        merged,
        {
          sourceName: "unfoldingWord Translation Notes",
          upstreamUrl: "https://git.door43.org/unfoldingWord/en_tn",
          license,
          licenseUrl,
        },
        flags.strict,
      ),
    );
  }

  return [
    {
      id:
        bookCodes.length === 1
          ? `unfoldingword/${bookCodes[0]}`
          : "unfoldingword/en_tn",
      pipe: "unfoldingword",
      title: flags.title ?? "unfoldingWord Translation Notes",
      by: resolvedBy,
      license,
      licenseUrl,
      upstreamUrl: "https://git.door43.org/unfoldingWord/en_tn",
      exportedAt: new Date().toISOString(),
      skipped: totalSkipped,
      importerWarnings: totalWarnings,
      files,
    },
  ];
}

// ---------- Pipe 4: Patristic Commentaries (`neuu-org/bible-commentaries-dataset`) ----------

async function buildPatristicBookIndex(flags: CliFlags): Promise<Map<string, string>> {
  const indexCache = path.join(flags.cacheDir, "neuu_patristic_book_index.json");
  if (!flags.noCache && fs.existsSync(indexCache)) {
    const cached = JSON.parse(fs.readFileSync(indexCache, "utf8")) as Record<string, string>;
    return new Map(Object.entries(cached));
  }

  const index = new Map<string, string>();
  const testaments = await fetchJson<GitHubContentItem[]>(PATRISTIC_API, flags);
  for (const tDir of testaments.filter((x) => x.type === "dir")) {
    const sections = await fetchJson<GitHubContentItem[]>(tDir.url, flags);
    for (const sDir of sections.filter((x) => x.type === "dir")) {
      const books = await fetchJson<GitHubContentItem[]>(sDir.url, flags);
      for (const bDir of books.filter((x) => x.type === "dir")) {
        // Normalize folder name ("1_corinthians", "song_of_solomon", "romans") via interleaf-core parseRef
        const candidate = bDir.name.replace(/_/g, " ");
        const parsed = parseRef(candidate);
        if (parsed) {
          index.set(parsed.book, `${bDir.url.split("?")[0]}/verses`);
        }
      }
    }
  }

  fs.mkdirSync(flags.cacheDir, { recursive: true });
  fs.writeFileSync(indexCache, JSON.stringify(Object.fromEntries(index), null, 2), "utf8");
  return index;
}

async function runPatristicPipe(targets: string[], flags: CliFlags): Promise<ExportedPackRecord[]> {
  const bookIndex = await buildPatristicBookIndex(flags);
  const rawTargets = targets.length > 0 ? targets : [...flags.books];
  if (rawTargets.length === 0) {
    throw new Error("Specify USFM book codes (e.g. PHM JUD ROM) or 'all' for patristic.");
  }
  const bookCodes = rawTargets.includes("all")
    ? [...bookIndex.keys()]
    : rawTargets.map((t) => {
        const p = parseRef(t);
        if (!p) throw new Error(`Invalid USFM book code '${t}'.`);
        return p.book;
      });

  const license = "CC BY 4.0 (dataset wrapper over Public Domain patristic texts)";
  const licenseUrl = "https://github.com/neuu-org/bible-commentaries-dataset/blob/main/LICENSE";
  const upstreamBase = "https://github.com/neuu-org/bible-commentaries-dataset";

  const files: ExportedFileRecord[] = [];
  let totalSkipped = 0;
  let totalWarnings = 0;
  const perBookLeafs: Array<{ code: string; source: string }> = [];

  for (const code of bookCodes) {
    const versesApi = bookIndex.get(code);
    if (!versesApi) {
      throw new Error(`Book '${code}' not found in neuu-org patristic cleaned index.`);
    }
    const verseEntries = await fetchJson<GitHubContentItem[]>(versesApi, flags);
    const jsonItems = verseEntries.filter((x) => x.type === "file" && x.name.endsWith(".json") && x.download_url);

    const verseObjects = await mapConcurrent(jsonItems, 12, async (item) => {
      const txt = await fetchText(item.download_url!, flags);
      return JSON.parse(txt) as Record<string, unknown>;
    });

    const bundle = JSON.stringify({ verses: verseObjects });
    const res = importToLeaf(bundle, {
      format: "patristic",
      filename: `${code}.json`,
      by: flags.by,
      title: flags.title,
      extraTags: flags.extraTags,
      referenceVerses: getReferenceVersesForBook(code),
    });
    totalSkipped += res.skipped;
    totalWarnings += res.warnings.length;
    if (res.importedNotes > 0) {
      perBookLeafs.push({ code, source: res.source });
    }
  }

  const resolvedBy = flags.by ?? "source:patristic";
  const shouldShard = flags.shard === "book" || (flags.shard === "auto" && perBookLeafs.length > 1);
  if (shouldShard) {
    for (const item of perBookLeafs) {
      files.push(
        validateAndWriteLeaf(
          flags.outDir,
          `patristic/${item.code}.leaf`,
          item.source,
          {
            sourceName: `Patristic & Historical Bible Commentaries (${item.code})`,
            upstreamUrl: upstreamBase,
            license,
            licenseUrl,
          },
          flags.strict,
        ),
      );
    }
  } else if (perBookLeafs.length > 0) {
    const merged =
      perBookLeafs.length === 1
        ? perBookLeafs[0].source
        : combineDocumentsToSource(
            perBookLeafs.map((x) => ({ name: `${x.code}.leaf`, source: x.source })),
            { title: flags.title ?? "Patristic Commentaries", by: resolvedBy, dedupe: true, order: "canonical" },
          ).source;
    const outPath =
      perBookLeafs.length === 1
        ? `patristic/${perBookLeafs[0].code}.leaf`
        : "patristic/commentaries.leaf";
    files.push(
      validateAndWriteLeaf(
        flags.outDir,
        outPath,
        merged,
        {
          sourceName: "Patristic & Historical Bible Commentaries",
          upstreamUrl: upstreamBase,
          license,
          licenseUrl,
        },
        flags.strict,
      ),
    );
  }

  return [
    {
      id: bookCodes.length === 1 ? `patristic/${bookCodes[0]}` : "patristic/commentaries",
      pipe: "patristic",
      title: flags.title ?? "Patristic Commentaries",
      by: resolvedBy,
      license,
      licenseUrl,
      upstreamUrl: upstreamBase,
      exportedAt: new Date().toISOString(),
      skipped: totalSkipped,
      importerWarnings: totalWarnings,
      files,
    },
  ];
}

// ---------- Pipe 4b: CCEL Native ThML XML (`ccel`) ----------

async function runCcelPipe(targets: string[], flags: CliFlags): Promise<ExportedPackRecord[]> {
  const requested = targets.length > 0 ? targets : ["john-calvin", "catena", "luther"];
  const booksByCode = new Map<string, string>();
  const bookOrder = new Map<string, number>();
  getBooksCatalog().forEach((b, idx) => {
    booksByCode.set(b.code, b.name);
    bookOrder.set(b.code, idx);
  });

  const records: ExportedPackRecord[] = [];

  for (const rawTarget of requested) {
    const target = rawTarget.toLowerCase();

    if (target === "john-calvin" || target === "calvin") {
      const urls = Array.from(
        { length: 45 },
        (_, idx) => `https://ccel.org/ccel/calvin/calcom${String(idx + 1).padStart(2, "0")}.xml`,
      );
      const license = "Public Domain (CCEL ThML XML, Calvin Translation Society)";
      const licenseUrl = "https://creativecommons.org/publicdomain/mark/1.0/";
      const upstreamUrl = "https://ccel.org/ccel/calvin/commentaries";

      const xmlList = await mapConcurrent(urls, 8, async (url) => ({
        url,
        slug: path.basename(url, ".xml"),
        xml: await fetchText(url, flags),
      }));

      const slicesByBook = new Map<string, LeafSourceFile[]>();
      let totalSkipped = 0;
      let totalWarnings = 0;

      for (const item of xmlList) {
        const res = importToLeaf(item.xml, {
          format: "thml",
          filename: `${item.slug}.xml`,
          by: flags.by ?? "source:john-calvin",
          extraTags: flags.extraTags,
        });
        totalSkipped += res.skipped;
        totalWarnings += res.warnings.length;
        if (res.importedNotes === 0) continue;

        const doc = parseDocument(res.source);
        const volBooks = new Set<string>();
        for (const a of doc.artifacts) {
          const refStr = a.kind === "xref" ? a.from : a.ref;
          const p = parseRef(refStr);
          if (p) volBooks.add(p.book);
        }

        for (const bk of volBooks) {
          if (flags.books.size > 0 && !flags.books.has(bk)) continue;
          let sliceSrc = volBooks.size === 1 ? res.source : extractBookScript(res.source, bk).text;
          if (!sliceSrc.trim()) continue;
          if (volBooks.size > 1 && !sliceSrc.startsWith("title ") && !sliceSrc.startsWith("v11n ")) {
            sliceSrc = `v11n eng\nby ${flags.by ?? "source:john-calvin"}\n\n${sliceSrc}`;
          }
          const arr = slicesByBook.get(bk) ?? [];
          arr.push({ name: `${item.slug}_${bk}.leaf`, source: sliceSrc });
          slicesByBook.set(bk, arr);
        }
      }

      const orderedBooks = [...slicesByBook.keys()].sort(
        (a, b) => (bookOrder.get(a) ?? 999) - (bookOrder.get(b) ?? 999),
      );
      const files: ExportedFileRecord[] = [];
      const resolvedBy = flags.by ?? "source:john-calvin";

      for (const bk of orderedBooks) {
        const bookName = booksByCode.get(bk) ?? bk;
        const slices = slicesByBook.get(bk)!;
        const merged = combineDocumentsToSource(slices, {
          title: `John Calvin's Commentaries — ${bookName}`,
          by: resolvedBy,
          dedupe: true,
          order: "canonical",
        }).source;

        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `helloao/john-calvin/${bk}.leaf`,
            merged,
            {
              sourceName: `John Calvin's Commentaries (${bookName})`,
              upstreamUrl,
              license,
              licenseUrl,
            },
            flags.strict,
          ),
        );
      }

      records.push({
        id: "helloao/john-calvin",
        pipe: "ccel",
        title: flags.title ?? "John Calvin's Commentaries",
        by: resolvedBy,
        license,
        licenseUrl,
        upstreamUrl,
        exportedAt: new Date().toISOString(),
        skipped: totalSkipped,
        importerWarnings: totalWarnings,
        files,
      });
      continue;
    }

    if (target === "catena") {
      const license = "Public Domain (CCEL ThML XML Mat/Mrk + HelloAO Luk/Jhn)";
      const licenseUrl = "https://creativecommons.org/publicdomain/mark/1.0/";
      const upstreamUrl = "https://ccel.org/ccel/aquinas/catena1.xml";
      const resolvedBy = flags.by ?? "source:catena";
      const files: ExportedFileRecord[] = [];
      let totalSkipped = 0;
      let totalWarnings = 0;

      // Matthew & Mark from native CCEL ThML XML (`catena1.xml`, `catena2.xml`)
      for (const [bk, slug] of [
        ["MAT", "catena1"],
        ["MRK", "catena2"],
      ] as const) {
        if (flags.books.size > 0 && !flags.books.has(bk)) continue;
        const url = `https://ccel.org/ccel/aquinas/${slug}.xml`;
        const xml = await fetchText(url, flags);
        const bookName = booksByCode.get(bk) ?? bk;
        const res = importToLeaf(xml, {
          format: "thml",
          filename: `${slug}.xml`,
          by: resolvedBy,
          title: `Catena Aurea (Thomas Aquinas) — ${bookName}`,
          extraTags: flags.extraTags,
        });
        totalSkipped += res.skipped;
        totalWarnings += res.warnings.length;
        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `helloao/catena/${bk}.leaf`,
            res.source,
            {
              sourceName: `Catena Aurea — ${bookName}`,
              upstreamUrl: url,
              license,
              licenseUrl,
            },
            flags.strict,
          ),
        );
      }

      // Luke & John from HelloAO (with glued inline Father attribution splitting in Rust)
      const helloJson = await fetchJson<HelloAoCompleteSimple>(
        `${HELLOAO_BASE}/api/c/catena/complete.simple.json`,
        flags,
      );
      for (const bk of ["LUK", "JHN"] as const) {
        if (flags.books.size > 0 && !flags.books.has(bk)) continue;
        const bookObj = helloJson.books.find((b) => parseRef(b.id)?.book === bk);
        if (!bookObj) continue;
        const bookName = booksByCode.get(bk) ?? bk;
        const payload = JSON.stringify({
          commentary: helloJson.commentary,
          books: [bookObj],
        });
        const res = importToLeaf(payload, {
          format: "helloao",
          filename: `catena_${bk}.json`,
          by: resolvedBy,
          title: `Catena Aurea (Thomas Aquinas) — ${bookName}`,
          extraTags: flags.extraTags,
          referenceVerses: getReferenceVersesForBook(bk),
        });
        totalSkipped += res.skipped;
        totalWarnings += res.warnings.length;
        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `helloao/catena/${bk}.leaf`,
            res.source,
            {
              sourceName: `Catena Aurea — ${bookName}`,
              upstreamUrl: `${HELLOAO_BASE}/api/c/catena/complete.simple.json`,
              license,
              licenseUrl,
            },
            flags.strict,
          ),
        );
      }

      records.push({
        id: "helloao/catena",
        pipe: "ccel",
        title: flags.title ?? "Catena Aurea (Thomas Aquinas)",
        by: resolvedBy,
        license,
        licenseUrl,
        upstreamUrl,
        exportedAt: new Date().toISOString(),
        skipped: totalSkipped,
        importerWarnings: totalWarnings,
        files,
      });
      continue;
    }

    if (target === "luther" || target === "luther-galatians") {
      const url = "https://ccel.org/ccel/luther/galatians.xml";
      const xml = await fetchText(url, flags);
      const resolvedBy = flags.by ?? "source:luther";
      const title = flags.title ?? "Luther's Commentary on Galatians";
      const license = "Public Domain (CCEL ThML XML, Theodore Graebner edition)";
      const licenseUrl = "https://creativecommons.org/publicdomain/mark/1.0/";

      const res = importToLeaf(xml, {
        format: "thml",
        filename: "galatians.xml",
        by: resolvedBy,
        title,
        extraTags: flags.extraTags,
      });

      const fileRec = validateAndWriteLeaf(
        flags.outDir,
        "helloao/luther.leaf",
        res.source,
        {
          sourceName: title,
          upstreamUrl: url,
          license,
          licenseUrl,
        },
        flags.strict,
      );

      records.push({
        id: "helloao/luther",
        pipe: "ccel",
        title,
        by: resolvedBy,
        license,
        licenseUrl,
        upstreamUrl: url,
        exportedAt: new Date().toISOString(),
        skipped: res.skipped,
        importerWarnings: res.warnings.length,
        files: [fileRec],
      });
      continue;
    }

    if (target === "matthew-henry" || target === "henry") {
      const urls = Array.from(
        { length: 6 },
        (_, idx) => `https://ccel.org/ccel/henry/mhc${idx + 1}.xml`,
      );
      const license = "Public Domain (CCEL ThML XML)";
      const licenseUrl = "https://creativecommons.org/publicdomain/mark/1.0/";
      const upstreamUrl = "https://ccel.org/ccel/henry/mhc1";
      const resolvedBy = flags.by ?? "source:matthew-henry";

      const xmlList = await mapConcurrent(urls, 6, async (url) => ({
        url,
        slug: path.basename(url, ".xml"),
        xml: await fetchText(url, flags),
      }));

      const slicesByBook = new Map<string, LeafSourceFile[]>();
      let totalSkipped = 0;
      let totalWarnings = 0;

      for (const item of xmlList) {
        const res = importToLeaf(item.xml, {
          format: "thml",
          filename: `${item.slug}.xml`,
          by: resolvedBy,
          extraTags: flags.extraTags,
        });
        totalSkipped += res.skipped;
        totalWarnings += res.warnings.length;
        if (res.importedNotes === 0) continue;

        const doc = parseDocument(res.source);
        const volBooks = new Set<string>();
        for (const a of doc.artifacts) {
          const refStr = a.kind === "xref" ? a.from : a.ref;
          const p = parseRef(refStr);
          if (p) volBooks.add(p.book);
        }

        for (const bk of volBooks) {
          if (flags.books.size > 0 && !flags.books.has(bk)) continue;
          let sliceSrc = volBooks.size === 1 ? res.source : extractBookScript(res.source, bk).text;
          if (!sliceSrc.trim()) continue;
          if (volBooks.size > 1 && !sliceSrc.startsWith("title ") && !sliceSrc.startsWith("v11n ")) {
            sliceSrc = `v11n eng\nby ${resolvedBy}\n\n${sliceSrc}`;
          }
          const arr = slicesByBook.get(bk) ?? [];
          arr.push({ name: `${item.slug}_${bk}.leaf`, source: sliceSrc });
          slicesByBook.set(bk, arr);
        }
      }

      const orderedBooks = [...slicesByBook.keys()].sort(
        (a, b) => (bookOrder.get(a) ?? 999) - (bookOrder.get(b) ?? 999),
      );
      const files: ExportedFileRecord[] = [];
      for (const bk of orderedBooks) {
        const bookName = booksByCode.get(bk) ?? bk;
        const slices = slicesByBook.get(bk)!;
        const merged = combineDocumentsToSource(slices, {
          title: `Matthew Henry's Complete Commentary — ${bookName}`,
          by: resolvedBy,
          dedupe: true,
          order: "canonical",
        }).source;

        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `ccel/matthew-henry/${bk}.leaf`,
            merged,
            {
              sourceName: `Matthew Henry's Complete Commentary (${bookName})`,
              upstreamUrl,
              license,
              licenseUrl,
            },
            flags.strict,
          ),
        );
      }

      records.push({
        id: "ccel/matthew-henry",
        pipe: "ccel",
        title: flags.title ?? "Matthew Henry's Complete Commentary",
        by: resolvedBy,
        license,
        licenseUrl,
        upstreamUrl,
        exportedAt: new Date().toISOString(),
        skipped: totalSkipped,
        importerWarnings: totalWarnings,
        files,
      });
      continue;
    }

    if (target === "john-wesley" || target === "wesley") {
      const url = "https://ccel.org/ccel/wesley/notes.xml";
      const xml = await fetchText(url, flags);
      const license = "Public Domain (CCEL ThML XML)";
      const licenseUrl = "https://creativecommons.org/publicdomain/mark/1.0/";
      const resolvedBy = flags.by ?? "source:john-wesley";

      const res = importToLeaf(xml, {
        format: "thml",
        filename: "notes.xml",
        by: resolvedBy,
        extraTags: flags.extraTags,
      });

      const doc = parseDocument(res.source);
      const presentBooks = new Set<string>();
      for (const a of doc.artifacts) {
        const refStr = a.kind === "xref" ? a.from : a.ref;
        const p = parseRef(refStr);
        if (p) presentBooks.add(p.book);
      }

      const orderedBooks = [...presentBooks].sort(
        (a, b) => (bookOrder.get(a) ?? 999) - (bookOrder.get(b) ?? 999),
      );
      const files: ExportedFileRecord[] = [];
      for (const bk of orderedBooks) {
        if (flags.books.size > 0 && !flags.books.has(bk)) continue;
        const bookName = booksByCode.get(bk) ?? bk;
        let sliceSrc = extractBookScript(res.source, bk).text;
        if (!sliceSrc.trim()) continue;
        if (!sliceSrc.startsWith("title ") && !sliceSrc.startsWith("v11n ")) {
          sliceSrc = `title "John Wesley's Explanatory Notes — ${bookName}"\nv11n eng\nby ${resolvedBy}\n\n${sliceSrc}`;
        }
        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `ccel/john-wesley/${bk}.leaf`,
            sliceSrc,
            {
              sourceName: `John Wesley's Explanatory Notes (${bookName})`,
              upstreamUrl: url,
              license,
              licenseUrl,
            },
            flags.strict,
          ),
        );
      }

      records.push({
        id: "ccel/john-wesley",
        pipe: "ccel",
        title: flags.title ?? "John Wesley's Explanatory Notes",
        by: resolvedBy,
        license,
        licenseUrl,
        upstreamUrl: url,
        exportedAt: new Date().toISOString(),
        skipped: res.skipped,
        importerWarnings: res.warnings.length,
        files,
      });
      continue;
    }

    throw new Error(`Unknown CCEL target '${rawTarget}' (supported: john-calvin, matthew-henry, john-wesley, catena, luther).`);
  }

  return records;
}

// ---------- Pipe 5: OpenBible.info / TSK Cross-References ----------

const OPENBIBLE_TSK_ZIP_URL = "https://a.openbible.info/data/cross-references.zip";

async function fetchTskTsv(flags: CliFlags): Promise<{ tsv: string; upstreamUrl: string }> {
  if (flags.input) {
    if (!fs.existsSync(flags.input)) {
      throw new Error(`TSK input file not found: ${flags.input}`);
    }
    return { tsv: fs.readFileSync(flags.input, "utf8"), upstreamUrl: `https://www.openbible.info/labs/cross-references/` };
  }
  const zipCache = path.join(flags.cacheDir, "openbible-cross-references.zip");
  fs.mkdirSync(flags.cacheDir, { recursive: true });
  if (flags.noCache || !fs.existsSync(zipCache)) {
    const res = await fetch(OPENBIBLE_TSK_ZIP_URL, {
      headers: { "User-Agent": "interleaf-pipe/0.1 (+https://interleaf.bible)" },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch OpenBible TSK zip (HTTP ${res.status}): ${OPENBIBLE_TSK_ZIP_URL}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(zipCache, buf);
  }
  const proc = Bun.spawnSync(["unzip", "-p", zipCache, "cross_references.txt"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(`Failed to extract cross_references.txt from ${zipCache}: ${proc.stderr.toString("utf8").trim()}`);
  }
  return { tsv: proc.stdout.toString("utf8"), upstreamUrl: OPENBIBLE_TSK_ZIP_URL };
}

async function runTskPipe(flags: CliFlags): Promise<ExportedPackRecord[]> {
  const { tsv, upstreamUrl } = await fetchTskTsv(flags);
  const resolvedBy = flags.by ?? "source:tsk";
  const title = flags.title ?? "Treasury of Scripture Knowledge (OpenBible.info)";
  const license = "CC BY 4.0 (OpenBible.info cross-references derived from TSK)";
  const licenseUrl = "https://creativecommons.org/licenses/by/4.0/";

  const res = importToLeaf(tsv, {
    format: "tsk",
    filename: "cross_references.txt",
    by: resolvedBy,
    title,
    minVotes: flags.minVotes,
    extraTags: flags.extraTags,
  });

  const files: ExportedFileRecord[] = [];
  const useSingle = flags.shard === "single";

  if (useSingle) {
    files.push(
      validateAndWriteLeaf(
        flags.outDir,
        "tsk/tsk.leaf",
        res.source,
        { sourceName: title, upstreamUrl, license, licenseUrl },
        flags.strict,
      ),
    );
  } else {
    const catalog = getBooksCatalog();
    const doc = parseDocument(res.source);
    const presentBooks = new Set<string>();
    for (const a of doc.artifacts) {
      const r = a.kind === "xref" ? a.from : a.ref;
      const bk = parseRef(r)?.book;
      if (bk) presentBooks.add(bk);
    }
    for (const book of catalog) {
      if (!presentBooks.has(book.code)) continue;
      if (flags.books.size > 0 && !flags.books.has(book.code)) continue;
      let bookSlice = extractBookScript(res.source, book.code).text;
      if (!bookSlice.trim()) continue;
      if (!bookSlice.startsWith("title ") && !bookSlice.startsWith("v11n ") && !bookSlice.startsWith("by ")) {
        bookSlice = `title "${title} — ${book.name}"\nv11n eng\nby ${resolvedBy}\n\n${bookSlice}`;
      }
      files.push(
        validateAndWriteLeaf(
          flags.outDir,
          `tsk/${book.code}.leaf`,
          bookSlice,
          { sourceName: `${title} — ${book.name}`, upstreamUrl, license, licenseUrl },
          flags.strict,
        ),
      );
    }
  }

  return [
    {
      id: "tsk/openbible",
      pipe: "tsk",
      title,
      by: resolvedBy,
      license,
      licenseUrl,
      upstreamUrl,
      exportedAt: new Date().toISOString(),
      skipped: res.skipped,
      importerWarnings: res.warnings.length,
      files,
    },
  ];
}

// ---------- Pipe 6: andcross-studio/open-library (`andcross-points-tsv/1`) ----------

interface AndcrossSpec {
  readonly slug: string;
  readonly resourceId: string;
  readonly indexPath: string;
  readonly title: string;
  readonly by: string;
  readonly license: string;
  readonly licenseUrl: string;
  readonly upstreamUrl: string;
  readonly defaultSingle: boolean;
}

const ANDCROSS_RAW_BASE = "https://raw.githubusercontent.com/andcross-studio/open-library/master";
const ANDCROSS_RELEASES_BASE = "https://github.com/andcross-studio/open-library/releases/download";

function andcrossBookIndexPath(resourceId: string): string {
  const h = crypto.createHash("sha256").update(resourceId).digest("hex")[0];
  return `data/live/index/book/${h}.jsonl`;
}

const ANDCROSS_SPECS: readonly AndcrossSpec[] = [
  {
    slug: "treasury-of-david",
    resourceId: "book:treasury-of-david",
    indexPath: andcrossBookIndexPath("book:treasury-of-david"),
    title: "Spurgeon's The Treasury of David",
    by: "source:charles-spurgeon",
    license: "Public Domain (via andcross-studio/open-library CC0-1.0)",
    licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
    upstreamUrl: "https://github.com/andcross-studio/open-library",
    defaultSingle: true,
  },
  {
    slug: "haydock",
    resourceId: "book:haydock-bible-commentary",
    indexPath: andcrossBookIndexPath("book:haydock-bible-commentary"),
    title: "Haydock's Catholic Bible Commentary (1859)",
    by: "source:george-leo-haydock",
    license: "Public Domain (via andcross-studio/open-library CC0-1.0)",
    licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
    upstreamUrl: "https://github.com/andcross-studio/open-library",
    defaultSingle: false,
  },
  {
    slug: "barnes-nt",
    resourceId: "book:barnes-notes-nt",
    indexPath: andcrossBookIndexPath("book:barnes-notes-nt"),
    title: "Albert Barnes' Notes on the New Testament",
    by: "source:albert-barnes",
    license: "Public Domain (via andcross-studio/open-library CC0-1.0)",
    licenseUrl: "https://creativecommons.org/publicdomain/mark/1.0/",
    upstreamUrl: "https://github.com/andcross-studio/open-library",
    defaultSingle: false,
  },
  {
    slug: "ante-nicene-citations",
    resourceId: "fathers:citations-by-verse",
    indexPath: "data/live/index/fathers.jsonl",
    title: "Early Church Fathers Scripture Citations",
    by: "source:early-church-fathers",
    license: "Public Domain / CC0 1.0 (via andcross-studio/open-library)",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    upstreamUrl: "https://github.com/andcross-studio/open-library",
    defaultSingle: false,
  },
  {
    slug: "hymns",
    resourceId: "crossrefs:hymns",
    indexPath: "data/live/index/crossrefs.jsonl",
    title: "Classic Christian Hymns by Verse",
    by: "source:hymns",
    license: "CC0 1.0 / Public Domain (via andcross-studio/open-library)",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    upstreamUrl: "https://github.com/andcross-studio/open-library",
    defaultSingle: true,
  },
  {
    slug: "catechism-refs",
    resourceId: "crossrefs:ccc",
    indexPath: "data/live/index/crossrefs.jsonl",
    title: "Catechism & CCC Scripture References",
    by: "source:catechisms",
    license: "CC0 1.0 / Public Domain (via andcross-studio/open-library)",
    licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
    upstreamUrl: "https://github.com/andcross-studio/open-library",
    defaultSingle: true,
  },
];

async function fetchAndcrossPointsTsv(spec: AndcrossSpec, flags: CliFlags): Promise<string> {
  const folderName = spec.resourceId.replace(":", ".");
  const cachedDir = path.join(flags.cacheDir, "andcross", "files", folderName);
  const findCachedGz = (): string | null => {
    if (!fs.existsSync(cachedDir)) return null;
    const hit = fs.readdirSync(cachedDir).find((f) => f.endsWith(".points.tsv.gz"));
    return hit ? path.join(cachedDir, hit) : null;
  };

  let gzPath = flags.noCache ? null : findCachedGz();
  if (!gzPath) {
    const idxText = await fetchText(`${ANDCROSS_RAW_BASE}/${spec.indexPath}`, flags);
    const entry = idxText
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { id: string; tag: string; archive: string })
      .find((r) => r.id === spec.resourceId);
    if (!entry) {
      throw new Error(`Could not locate '${spec.resourceId}' in andcross ${spec.indexPath}`);
    }
    const archiveUrl = `${ANDCROSS_RELEASES_BASE}/${entry.tag}/${entry.archive}`;
    const extractRoot = path.join(flags.cacheDir, "andcross");
    fs.mkdirSync(extractRoot, { recursive: true });
    const proc = Bun.spawnSync(
      ["sh", "-c", `curl -fsSL "$1" | tar -xz -C "$2" "*$3*"`, "--", archiveUrl, extractRoot, folderName],
      { stdout: "pipe", stderr: "pipe" },
    );
    gzPath = findCachedGz();
    if (!gzPath) {
      throw new Error(
        `Failed to extract '${folderName}' from ${archiveUrl} (exit ${proc.exitCode}): ${proc.stderr.toString("utf8").trim()}`,
      );
    }
  }
  return zlib.gunzipSync(fs.readFileSync(gzPath)).toString("utf8");
}

async function runAndcrossPipe(targets: string[], flags: CliFlags): Promise<ExportedPackRecord[]> {
  const specs =
    targets.length === 0 || targets.includes("all")
      ? [...ANDCROSS_SPECS]
      : targets.map((t) => {
          const hit = ANDCROSS_SPECS.find((s) => s.slug === t.toLowerCase());
          if (!hit) {
            throw new Error(
              `Unknown andcross target '${t}' (supported: ${ANDCROSS_SPECS.map((s) => s.slug).join(", ")})`,
            );
          }
          return hit;
        });

  const booksByCode = new Map<string, string>();
  const bookOrder = new Map<string, number>();
  getBooksCatalog().forEach((b, idx) => {
    booksByCode.set(b.code, b.name);
    bookOrder.set(b.code, idx);
  });

  const records: ExportedPackRecord[] = [];
  for (const spec of specs) {
    const tsv = await fetchAndcrossPointsTsv(spec, flags);
    const resolvedBy = flags.by ?? spec.by;
    const title = flags.title ?? spec.title;
    const res = importToLeaf(tsv, {
      format: "andcross",
      filename: `${spec.slug}.points.tsv`,
      by: resolvedBy,
      title,
      extraTags: flags.extraTags,
    });

    const files: ExportedFileRecord[] = [];
    const useSingle = flags.shard === "single" || (flags.shard === "auto" && spec.defaultSingle);

    if (useSingle) {
      files.push(
        validateAndWriteLeaf(
          flags.outDir,
          `andcross/${spec.slug}.leaf`,
          res.source,
          {
            sourceName: title,
            upstreamUrl: spec.upstreamUrl,
            license: spec.license,
            licenseUrl: spec.licenseUrl,
          },
          flags.strict,
        ),
      );
    } else {
      const doc = parseDocument(res.source);
      const presentBooks = new Set<string>();
      for (const a of doc.artifacts) {
        const r = a.kind === "xref" ? a.from : a.ref;
        const bk = parseRef(r)?.book;
        if (bk) presentBooks.add(bk);
      }
      const orderedBooks = [...presentBooks].sort(
        (a, b) => (bookOrder.get(a) ?? 999) - (bookOrder.get(b) ?? 999),
      );
      for (const bk of orderedBooks) {
        if (flags.books.size > 0 && !flags.books.has(bk)) continue;
        const bookName = booksByCode.get(bk) ?? bk;
        let sliceSrc = extractBookScript(res.source, bk).text;
        if (!sliceSrc.trim()) continue;
        if (!sliceSrc.startsWith("title ") && !sliceSrc.startsWith("v11n ") && !sliceSrc.startsWith("by ")) {
          sliceSrc = `title "${title} — ${bookName}"\nv11n eng\nby ${resolvedBy}\n\n${sliceSrc}`;
        }
        files.push(
          validateAndWriteLeaf(
            flags.outDir,
            `andcross/${spec.slug}/${bk}.leaf`,
            sliceSrc,
            {
              sourceName: `${title} (${bookName})`,
              upstreamUrl: spec.upstreamUrl,
              license: spec.license,
              licenseUrl: spec.licenseUrl,
            },
            flags.strict,
          ),
        );
      }
    }

    records.push({
      id: `andcross/${spec.slug}`,
      pipe: "andcross",
      title,
      by: resolvedBy,
      license: spec.license,
      licenseUrl: spec.licenseUrl,
      upstreamUrl: spec.upstreamUrl,
      exportedAt: new Date().toISOString(),
      skipped: res.skipped,
      importerWarnings: res.warnings.length,
      files,
    });
  }
  return records;
}

// ---------- Pipe 7: Local File ----------

async function runFilePipe(targets: string[], flags: CliFlags): Promise<ExportedPackRecord[]> {
  if (targets.length === 0) {
    throw new Error("Provide at least one local file path for 'file'.");
  }
  const records: ExportedPackRecord[] = [];
  for (const inputPath of targets) {
    const abs = path.resolve(process.cwd(), inputPath);
    const raw = fs.readFileSync(abs, "utf8");
    const base = path.basename(abs);
    const stem = base.replace(/\.[^.]+$/, "");
    const opts: ImportOptions = {
      format: flags.format ?? "auto",
      filename: base,
      by: flags.by,
      title: flags.title,
      extraTags: flags.extraTags,
    };
    const res = importToLeaf(raw, opts);
    const doc = parseDocument(res.source);
    const title = flags.title ?? doc.header.title ?? stem;
    const resolvedBy = doc.header.by ?? flags.by ?? "source:local";
    const fileRec = validateAndWriteLeaf(
      flags.outDir,
      `local/${stem}.leaf`,
      res.source,
      {
        sourceName: title,
        upstreamUrl: `file://${abs}`,
        license: "See local source",
        licenseUrl: null,
      },
      flags.strict,
    );
    records.push({
      id: `file/${stem}`,
      pipe: "file",
      title,
      by: resolvedBy,
      license: "See local source",
      licenseUrl: null,
      upstreamUrl: `file://${abs}`,
      exportedAt: new Date().toISOString(),
      skipped: res.skipped,
      importerWarnings: res.warnings.length,
      files: [fileRec],
    });
  }
  return records;
}

// ---------- Catalog listing & Starter preset ----------

async function runList(flags: CliFlags): Promise<void> {
  const helloao = await fetchHelloAoCatalog(flags);
  console.log(`HelloAO Commentaries (${helloao.length} available via 'helloao <id>'):`);
  for (const c of helloao) {
    console.log(
      `  - ${c.id.padEnd(24)} ${c.name} (${c.numberOfBooks ?? "?"} books, ${c.totalNumberOfVerses ?? "?"} verses)`,
    );
  }
  console.log(`\nCreeds.json Proof-Texted Works (${DEFAULT_PROOF_CREEDS.length} via 'creeds <slug>'):`);
  for (const slug of DEFAULT_PROOF_CREEDS) {
    console.log(`  - ${slug}`);
  }
  console.log(`\nunfoldingWord Translation Notes (66 Protestant books via 'unfoldingword <USFM|all>'):`);
  console.log("  - Example: mise run pipe:leaf -- unfoldingword ROM JHN");
  console.log(`\nPatristic Commentaries (neuu-org/bible-commentaries-dataset via 'patristic <USFM|all>'):`);
  console.log("  - Example: mise run pipe:leaf -- patristic PHM ROM");
}

async function runStarter(flags: CliFlags): Promise<ExportedPackRecord[]> {
  const all: ExportedPackRecord[] = [];
  // 1. HelloAO starter packs (Geneva 1599, Tyndale OSN, Catena Aurea, QuotingPassages)
  all.push(...(await runHelloAoPipe(["geneva", "tyndale", "catena", "quotingpassages"], flags)));
  // 2. Creeds.json starter packs (Westminster Confession + Heidelberg Catechism)
  all.push(...(await runCreedsPipe(["westminster_confession_of_faith", "heidelberg_catechism"], flags)));
  // 3. unfoldingWord Translation Notes (Philemon + Romans sample unless --book specified)
  const utnBooks = flags.books.size > 0 ? [...flags.books] : ["PHM", "ROM"];
  all.push(...(await runUnfoldingWordPipe(utnBooks, flags)));
  // 4. Patristic Commentaries (Philemon sample unless --book specified — fast, clean, multi-Father!)
  const patBooks = flags.books.size > 0 ? [...flags.books] : ["PHM"];
  all.push(...(await runPatristicPipe(patBooks, flags)));
  return all;
}

// ---------- Main entry ----------

async function main(): Promise<void> {
  await initInterleafWasm();
  const { command, targets, flags } = parseCli(process.argv.slice(2));

  if (command === "help") {
    printHelp();
    return;
  }
  if (command === "list") {
    await runList(flags);
    return;
  }

  let records: ExportedPackRecord[];
  switch (command) {
    case "starter":
      records = await runStarter(flags);
      break;
    case "helloao":
      records = await runHelloAoPipe(targets, flags);
      break;
    case "ccel":
      records = await runCcelPipe(targets, flags);
      break;
    case "creeds":
      records = await runCreedsPipe(targets, flags);
      break;
    case "unfoldingword":
    case "utn":
      records = await runUnfoldingWordPipe(targets, flags);
      break;
    case "patristic":
      records = await runPatristicPipe(targets, flags);
      break;
    case "tsk":
      records = await runTskPipe(flags);
      break;
    case "andcross":
      records = await runAndcrossPipe(targets, flags);
      break;
    case "file":
      records = await runFilePipe(targets, flags);
      break;
    default:
      throw new Error(`Unknown command '${command}'. Run with --help for usage.`);
  }

  updateManifest(flags.outDir, records);

  if (flags.json) {
    console.log(JSON.stringify({ outDir: flags.outDir, packs: records }, null, 2));
    return;
  }

  let totalFiles = 0;
  let totalBytes = 0;
  let totalNotes = 0;
  let totalXrefs = 0;
  let totalChains = 0;

  for (const pack of records) {
    const pBytes = pack.files.reduce((s, f) => s + f.bytes, 0);
    const pNotes = pack.files.reduce((s, f) => s + f.notes, 0);
    const pXrefs = pack.files.reduce((s, f) => s + f.xrefs, 0);
    const pChains = pack.files.reduce((s, f) => s + f.chains, 0);
    totalFiles += pack.files.length;
    totalBytes += pBytes;
    totalNotes += pNotes;
    totalXrefs += pXrefs;
    totalChains += pChains;

    console.log(
      `[OK] ${pack.id} -> ${pack.files.length} file(s), ${formatBytes(pBytes)} ` +
        `(${pNotes} notes, ${pXrefs} xrefs, ${pChains} chains, 0 errors, idempotent)`,
    );
  }
  console.log(
    `\nExported ${records.length} pack(s), ${totalFiles} verified .leaf file(s) (${formatBytes(totalBytes)}: ` +
      `${totalNotes} notes, ${totalXrefs} xrefs, ${totalChains} chains) -> ${flags.outDir}`,
  );
}

main().catch((err) => {
  console.error(`pipe:leaf error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
