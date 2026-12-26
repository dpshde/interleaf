#!/usr/bin/env bun
/**
 * Wave 1C Open `.leaf` Library Builder:
 *   - Upgrades `catena` Luke & John from `andcross` `book:catena-aurea` (1841 Oxford Newman, PD)
 *   - Builds Gustave Dore Bible Engravings (`art-dore`, PD/CC0 via andcross)
 *   - Builds CCEL ThML Commentaries & Church Fathers (`ryle-matthew`, `augustine-john`,
 *     `augustine-psalms`, `chrysostom-homilies`) via Rust `thml` importer
 *   - Builds Rashi on the Torah (`rashi-torah`, PD via Sefaria API v3)
 *   - Builds Flagship Tier 3 Treatise Inversions (`calvin-institutes`, `augustine-confessions`,
 *     `athanasius-incarnation`, `bunyan-pilgrims-progress`) via Rust `treatise` inverter
 *
 * Usage:
 *   bun run scripts/pipe-wave1c.ts --out-dir=../interleaf-library [targets...]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { parseRef } from "../src/core/bible";
import { formatDocument } from "../src/core/format";
import { decodeIlpackRaw } from "../src/core/ilpack";
import { importToLeaf } from "../src/core/importers";
import { extractBookScript, parseDocument } from "../src/core/parser";
import { getBooksCatalog, initInterleafWasm } from "../src/core/wasm-bridge";

const CACHE_DIR = "/tmp/interleaf-wave1-cache";
fs.mkdirSync(CACHE_DIR, { recursive: true });

const args = process.argv.slice(2);
const outDirArg =
  args.find((a) => a.startsWith("--out-dir="))?.slice("--out-dir=".length) ??
  "../interleaf-library";
const LIB_ROOT = path.resolve(process.cwd(), outDirArg);
const LEAF_ROOT = path.join(LIB_ROOT, "leaf");
const selectedTargets = new Set(args.filter((a) => !a.startsWith("--")));
const runAll = selectedTargets.size === 0 || selectedTargets.has("all");

function shouldRun(name: string): boolean {
  return runAll || selectedTargets.has(name);
}

let cachedAllVerses: Record<string, string[]> | null = null;
function loadReferenceVerses(): Record<string, string[]> | undefined {
  if (cachedAllVerses) return cachedAllVerses;
  const candidates = [
    path.resolve(process.cwd(), "public/data/corpus-web.ilpack.br"),
    path.resolve(process.cwd(), "../interleaf/public/data/corpus-web.ilpack.br"),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) return undefined;
  const raw = zlib.brotliDecompressSync(fs.readFileSync(found));
  const decoded = decodeIlpackRaw(new Uint8Array(raw));
  const map: Record<string, string[]> = {};
  for (const v of decoded.verses) {
    const texts: string[] = [];
    if (v.text.KJV) texts.push(v.text.KJV);
    if (v.text.BSB) texts.push(v.text.BSB);
    if (texts.length > 0) map[v.ref] = texts;
  }
  cachedAllVerses = map;
  return map;
}

async function fetchCached(url: string, cacheKey: string): Promise<string> {
  const safe = cacheKey.replace(/[^a-zA-Z0-9._-]/g, "_");
  const cachePath = path.join(CACHE_DIR, safe);
  if (fs.existsSync(cachePath)) return fs.readFileSync(cachePath, "utf8");
  const res = await fetch(url, {
    headers: { "User-Agent": "InterleafLibraryBuilder/1.0 (https://github.com/dpshde/interleaf-library)" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const text = await res.text();
  fs.writeFileSync(cachePath, text, "utf8");
  return text;
}

async function fetchCachedBinary(url: string, cacheKey: string): Promise<string> {
  const safe = cacheKey.replace(/[^a-zA-Z0-9._-]/g, "_");
  const cachePath = path.join(CACHE_DIR, safe);
  if (fs.existsSync(cachePath)) return cachePath;
  const res = await fetch(url, {
    headers: { "User-Agent": "InterleafLibraryBuilder/1.0 (https://github.com/dpshde/interleaf-library)" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(cachePath, buf);
  return cachePath;
}

function cleanProse(s: string): string {
  return s
    .replace(/\r\n/g, "\n")
    .replace(/\uFFFD/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ARTIFACT_RES = [
  { key: "fffd", re: /\uFFFD/ },
  { key: "ent", re: /&(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/i },
  { key: "xml", re: /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/i },
  { key: "brack", re: /\[\[\[|\]\]\]/ },
  { key: "glued", re: /(?<!\.\.)(?<=[a-z])[.?!][A-Z][a-z]{2,}:/ },
];

function auditLeafText(src: string): { total: number; summary: string } {
  const counts: Record<string, number> = { fffd: 0, ent: 0, xml: 0, brack: 0, glued: 0 };
  let inNote = false;
  for (const line of src.split("\n")) {
    if (line.startsWith("  note:")) {
      inNote = true;
      continue;
    }
    if (inNote && (line.startsWith("    ") || line === "")) {
      const t = line.trim();
      if (!t) continue;
      for (const r of ARTIFACT_RES) {
        if (r.re.test(t)) counts[r.key]!++;
      }
    } else if (inNote) {
      inNote = false;
    }
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const parts = Object.entries(counts)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${k}=${v}`);
  return { total, summary: parts.length ? parts.join(",") : "clean" };
}

function scrubHardNoteArtifacts(src: string): string {
  // Neutralize rare upstream XML-decoded HTML entities or stray tags inside note bodies
  // without altering .leaf syntax lines.
  const lines = src.split("\n");
  let inNote = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("  note:")) {
      inNote = true;
      continue;
    }
    if (inNote && line.startsWith("    ")) {
      let body = line.slice(4);
      body = body
        .replace(/\uFFFD/g, "")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&apos;|&#39;/gi, "'")
        .replace(/<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/gi, "")
        .replace(/\[\[\[/g, "[[")
        .replace(/\]\]\]/g, "]]")
        .replace(/(?<!\.\.)(?<=[a-z])([.?!])([A-Z][a-z]{2,}:)/g, "$1 $2");
      lines[i] = `    ${body.trimEnd()}`;
    } else if (inNote && line !== "") {
      inNote = false;
    }
  }
  return lines.join("\n");
}

function finalizeAndWriteLeaf(
  relPath: string,
  rawLeaf: string,
  headerComments: readonly string[],
): { notes: number; xrefs: number; chains: number; bytes: number; artifacts: number; artSummary: string } {
  const scrubbed = scrubHardNoteArtifacts(formatDocument(rawLeaf));
  const full = `${headerComments.join("\n")}\n${scrubbed}`;
  const formatted = formatDocument(full);
  const doc = parseDocument(formatted);
  const errs = doc.diagnostics.filter((d) => d.severity === "error");
  const warns = doc.diagnostics.filter((d) => d.severity === "warning");
  if (errs.length > 0 || warns.length > 0) {
    const first = errs[0] ?? warns[0];
    throw new Error(
      `${relPath}: validation failed (${errs.length} err, ${warns.length} warn) — L${first?.line}: ${first?.message}`,
    );
  }
  if (formatDocument(formatted) !== formatted) {
    throw new Error(`${relPath}: not formatter-idempotent`);
  }
  const abs = path.join(LEAF_ROOT, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, formatted, "utf8");
  let notes = 0;
  let xrefs = 0;
  for (const a of doc.artifacts) {
    if (a.kind === "note") notes++;
    else if (a.kind === "xref") xrefs++;
  }
  const audit = auditLeafText(formatted);
  return {
    notes,
    xrefs,
    chains: doc.chains.length,
    bytes: Buffer.byteLength(formatted, "utf8"),
    artifacts: audit.total,
    artSummary: audit.summary,
  };
}

function normalizeOsisRef(osis: string): string | null {
  const s = osis.trim();
  if (!s) return null;
  const dashIdx = s.indexOf("-");
  if (dashIdx > 0) {
    const lhs = s.slice(0, dashIdx).trim();
    const rhs = s.slice(dashIdx + 1).trim();
    const p1 = parseRef(lhs.replace(/\./g, " "));
    const p2 = parseRef(rhs.replace(/\./g, " "));
    if (p1 && p2 && p1.book === p2.book) {
      if (p1.chapter && p2.chapter && p1.chapter === p2.chapter && p1.verseStart && p2.verseStart) {
        if (p1.verseStart === p2.verseStart) return `${p1.book}.${p1.chapter}.${p1.verseStart}`;
        if (p1.verseStart < p2.verseStart) {
          const r = `${p1.book}.${p1.chapter}.${p1.verseStart}-${p2.verseStart}`;
          if (parseRef(r)) return r;
        }
      }
      if (p1.chapter && p2.chapter && p1.chapter < p2.chapter && p1.verseStart && p2.verseStart) {
        const r = `${p1.book}.${p1.chapter}.${p1.verseStart}-${p2.chapter}.${p2.verseStart}`;
        if (parseRef(r)) return r;
      }
    }
    if (p1) return p1.canonical;
  }
  const direct = parseRef(s) ?? parseRef(s.replace(/\./g, " "));
  return direct ? direct.canonical : null;
}

function writeShardedNotesByBook(
  packDir: string,
  titleBase: string,
  by: string,
  headerMeta: { source: string; upstream: string; license: string },
  entries: readonly { ref: string; text: string; tags?: string[]; by?: string }[],
): { books: number; notes: number; bytes: number; artifacts: number } {
  const catalog = getBooksCatalog();
  const bookNameByCode = new Map(catalog.map((b) => [b.code, b.name]));
  const byBook = new Map<string, { ref: string; text: string; tags?: string[]; by?: string }[]>();

  for (const e of entries) {
    const parsed = parseRef(e.ref);
    if (!parsed) continue;
    const list = byBook.get(parsed.book) ?? [];
    list.push({ ...e, ref: parsed.canonical });
    byBook.set(parsed.book, list);
  }

  const absDir = path.join(LEAF_ROOT, packDir);
  if (fs.existsSync(absDir)) {
    for (const f of fs.readdirSync(absDir)) {
      if (f.endsWith(".leaf")) fs.unlinkSync(path.join(absDir, f));
    }
  }

  let totalNotes = 0;
  let totalBytes = 0;
  let totalArtifacts = 0;
  let bookCount = 0;

  for (const book of catalog) {
    const bookEntries = byBook.get(book.code);
    if (!bookEntries || bookEntries.length === 0) continue;
    const bookName = bookNameByCode.get(book.code) ?? book.code;
    const payload = JSON.stringify({
      artifacts: bookEntries.map((e) => ({
        kind: "note",
        ref: e.ref,
        text: e.text,
        tags: e.tags ?? [],
        ...(e.by ? { blame: { by: e.by } } : {}),
      })),
    });
    const imp = importToLeaf(payload, {
      format: "json",
      by,
      title: `${titleBase} — ${bookName}`,
    });
    const stats = finalizeAndWriteLeaf(`${packDir}/${book.code}.leaf`, imp.source, [
      `# Source: ${headerMeta.source} — ${bookName}`,
      `# Upstream: ${headerMeta.upstream}`,
      `# License: ${headerMeta.license}`,
    ]);
    totalNotes += stats.notes;
    totalBytes += stats.bytes;
    totalArtifacts += stats.artifacts;
    bookCount++;
  }
  return { books: bookCount, notes: totalNotes, bytes: totalBytes, artifacts: totalArtifacts };
}

function shardLeafDocumentByBook(
  packDir: string,
  titleBase: string,
  by: string,
  fullLeaf: string,
  headerMeta: { source: string; upstream: string; license: string },
): { books: number; notes: number; xrefs: number; chains: number; bytes: number; artifacts: number } {
  const catalog = getBooksCatalog();
  const absDir = path.join(LEAF_ROOT, packDir);
  if (fs.existsSync(absDir)) {
    for (const f of fs.readdirSync(absDir)) {
      if (f.endsWith(".leaf")) fs.unlinkSync(path.join(absDir, f));
    }
  }

  let books = 0;
  let notes = 0;
  let xrefs = 0;
  let chains = 0;
  let bytes = 0;
  let artifacts = 0;

  for (const bk of catalog) {
    const slice = extractBookScript(fullLeaf, bk.code);
    const extracted = slice.text;
    if (!extracted || extracted.trim().length === 0) continue;
    const doc = parseDocument(extracted);
    if (doc.artifacts.length === 0 && doc.chains.length === 0) continue;
    const hasHeader = /^title\s+"/m.test(extracted);
    const withHeader = hasHeader
      ? extracted
          .replace(/^title ".*"$/m, `title "${titleBase} — ${bk.name}"`)
          .replace(/^by .*$/m, `by ${by}`)
      : `title "${titleBase} — ${bk.name}"\nv11n eng\nby ${by}\n\n${extracted}\n`;
    const stats = finalizeAndWriteLeaf(`${packDir}/${bk.code}.leaf`, withHeader, [
      `# Source: ${headerMeta.source} — ${bk.name}`,
      `# Upstream: ${headerMeta.upstream}`,
      `# License: ${headerMeta.license}`,
    ]);
    books++;
    notes += stats.notes;
    xrefs += stats.xrefs;
    chains += stats.chains;
    bytes += stats.bytes;
    artifacts += stats.artifacts;
  }
  return { books, notes, xrefs, chains, bytes, artifacts };
}

// ---------- 1. Upgrade Catena Aurea Luke & John from andcross (1841 Oxford Newman, PD) ----------

const CATENA_FATHERS: readonly [string, string][] = [
  ["Pseudo-Chrysostom", "source:pseudo-chrysostom"],
  ["Cyril of Alexandria", "source:cyril-of-alexandria"],
  ["Gregory of Nyssa", "source:gregory-of-nyssa"],
  ["Gregory of Nazianzus", "source:gregory-of-nazianzus"],
  ["Gregory Nazianzen", "source:gregory-of-nazianzus"],
  ["John of Damascus", "source:john-of-damascus"],
  ["John Damascene", "source:john-of-damascus"],
  ["Hilary of Poitiers", "source:hilary-of-poitiers"],
  ["Isidore of Seville", "source:isidore-of-seville"],
  ["Isidore of Pelusium", "source:isidore-of-pelusium"],
  ["Glossa Ordinaria", "source:glossa-ordinaria"],
  ["Greek Gloss", "source:greek-gloss"],
  ["Theophylact", "source:theophylact"],
  ["Chrysostom", "source:chrysostom"],
  ["Augustine", "source:augustine"],
  ["Athanasius", "source:athanasius"],
  ["Epiphanius", "source:epiphanius"],
  ["Ambrose", "source:ambrose"],
  ["Jerome", "source:jerome"],
  ["Origen", "source:origen"],
  ["Gregory", "source:gregory-the-great"],
  ["Eusebius", "source:eusebius"],
  ["Hilary", "source:hilary-of-poitiers"],
  ["Isidore", "source:isidore-of-seville"],
  ["Alcuin", "source:alcuin"],
  ["Cyril", "source:cyril-of-alexandria"],
  ["Basil", "source:basil-the-great"],
  ["Bede", "source:bede"],
  ["Gloss", "source:glossa-ordinaria"],
  ["Titus Bostrensis", "source:titus-of-bostra"],
  ["TITUS BOSTRENSIS", "source:titus-of-bostra"],
  ["Titus", "source:titus-of-bostra"],
  ["Leo", "source:leo-the-great"],
  ["Rabanus", "source:rabanus-maurus"],
  ["Remigius", "source:remigius"],
  ["Cyprian", "source:cyprian"],
  ["Irenaeus", "source:irenaeus"],
  ["Tertullian", "source:tertullian"],
  ["Damascene", "source:john-of-damascus"],
  ["Cassian", "source:john-cassian"],
  ["Didymus", "source:didymus-the-blind"],
  ["Maximus", "source:maximus-the-confessor"],
  ["Dionysius", "source:dionysius"],
  ["Photius", "source:photius"],
  ["Severus", "source:severus-of-antioch"],
  ["Anselm", "source:anselm"],
  ["Clement", "source:clement-of-alexandria"],
  ["Gennadius", "source:gennadius"],
  ["Victor", "source:victor-of-antioch"],
];

const FATHER_NAMES_RE = new RegExp(
  `(?:^|\\s+)(${CATENA_FATHERS.map(([n]) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})[:;]\\s+`,
  "g",
);
const FATHER_ACTOR_MAP = new Map<string, string>(CATENA_FATHERS);

function splitCatenaFathers(text: string): { actor: string; body: string }[] {
  const cleaned = cleanProse(text);
  const matches: { idx: number; end: number; name: string }[] = [];
  FATHER_NAMES_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FATHER_NAMES_RE.exec(cleaned)) !== null) {
    matches.push({ idx: m.index, end: m.index + m[0].length, name: m[1]! });
  }
  if (matches.length === 0) {
    return [{ actor: "source:catena", body: cleaned }];
  }
  const out: { actor: string; body: string }[] = [];
  if (matches[0]!.idx > 0) {
    const lead = cleaned.slice(0, matches[0]!.idx).trim();
    if (lead.length > 0) out.push({ actor: "source:catena", body: lead });
  }
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i]!;
    const end = i + 1 < matches.length ? matches[i + 1]!.idx : cleaned.length;
    const body = cleaned.slice(cur.end, end).trim();
    if (!body) continue;
    const actor = FATHER_ACTOR_MAP.get(cur.name) ?? "source:catena";
    out.push({ actor, body });
  }
  return out;
}

async function upgradeCatenaLukeJohn(): Promise<void> {
  console.log("\n=== Upgrade: Catena Aurea Luke & John (andcross 1841 Oxford Newman, PD) ===");
  const url =
    "https://github.com/andcross-studio/open-library/releases/download/live-r20261218T143903Z-b01/open-library-live-r20261218T143903Z-b01-reference-cc0-pd.tar.gz";
  const tarPath = await fetchCachedBinary(url, "andcross_catena_b01.tar.gz");
  const gzBuf = execFileSync(
    "tar",
    ["-xOzf", tarPath, "files/book.catena-aurea/book_catena-aurea@v1.points.tsv.gz"],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const tsv = zlib.gunzipSync(gzBuf).toString("utf8");

  const byGospel: Record<"LUK" | "JHN", { ref: string; text: string; tags: string[]; by: string }[]> = {
    LUK: [],
    JHN: [],
  };

  for (const line of tsv.split("\n")) {
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 4) continue;
    const rec = JSON.parse(cols[3]!) as { anchor?: string; text?: string };
    if (!rec.anchor || !rec.text) continue;
    const canon = normalizeOsisRef(rec.anchor);
    if (!canon) continue;
    const parsed = parseRef(canon);
    if (!parsed || (parsed.book !== "LUK" && parsed.book !== "JHN")) continue;
    for (const seg of splitCatenaFathers(rec.text)) {
      byGospel[parsed.book].push({
        ref: canon,
        text: seg.body,
        tags: ["catena-aurea", "patristic"],
        by: seg.actor,
      });
    }
  }

  for (const [bk, name] of [
    ["LUK", "Luke"],
    ["JHN", "John"],
  ] as const) {
    const payload = JSON.stringify({
      artifacts: byGospel[bk].map((e) => ({
        kind: "note",
        ref: e.ref,
        text: e.text,
        tags: e.tags,
        blame: { by: e.by },
      })),
    });
    const imp = importToLeaf(payload, {
      format: "json",
      by: "source:catena",
      title: `Catena Aurea (Thomas Aquinas) — ${name}`,
    });
    const stats = finalizeAndWriteLeaf(`catena/${bk}.leaf`, imp.source, [
      `# Source: Catena Aurea — ${name} (1841 Oxford Newman edition via andcross-studio/open-library)`,
      `# Upstream: https://github.com/andcross-studio/open-library`,
      `# License: Public Domain (1841 Oxford translation via andcross CC0-1.0) (https://creativecommons.org/publicdomain/mark/1.0/)`,
    ]);
    console.log(
      `  [OK] catena/${bk}.leaf                 notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes} audit=${stats.artSummary}`,
    );
  }
}

// ---------- 2. Gustave Dore Bible Engravings (1866, PD/CC0 via andcross) ----------

async function buildArtDore(): Promise<void> {
  console.log("\n=== Wave 1C: Gustave Dore Bible Engravings (1866, PD/CC0) ===");
  const url =
    "https://github.com/andcross-studio/open-library/releases/download/live-r20261217T005031Z-b03/open-library-live-r20261217T005031Z-b03-reference-cc0-pd.tar.gz";
  const tarPath = await fetchCachedBinary(url, "andcross_dore_b03.tar.gz");
  const gzBuf = execFileSync("tar", ["-xOzf", tarPath, "files/art.dore/art_dore@v2.points.tsv.gz"], {
    maxBuffer: 64 * 1024 * 1024,
  });
  const tsv = zlib.gunzipSync(gzBuf).toString("utf8");

  const artifacts: unknown[] = [];
  for (const line of tsv.split("\n")) {
    if (!line.trim()) continue;
    const cols = line.split("\t");
    if (cols.length < 4) continue;
    const rec = JSON.parse(cols[3]!) as {
      anchor_osis?: string;
      ref?: string;
      n?: number;
      title?: string;
      title_fr?: string;
      caption_1866?: string;
      source?: { page?: string };
    };
    const canon = normalizeOsisRef(rec.anchor_osis ?? rec.ref ?? "");
    if (!canon || !rec.title) continue;
    const plateNum = typeof rec.n === "number" ? `Plate ${rec.n}: ` : "";
    const parts = [`${plateNum}${cleanProse(rec.title)}`];
    if (rec.title_fr) parts.push(`1866 French title: ${cleanProse(rec.title_fr)}`);
    if (rec.source?.page) parts.push(`BnF 1866 scan: ${rec.source.page}`);
    artifacts.push({
      kind: "note",
      ref: canon,
      text: parts.join("\n"),
      tags: ["art", "dore-1866"],
    });
  }

  const imp = importToLeaf(JSON.stringify({ artifacts }), {
    format: "json",
    by: "source:gustave-dore",
    title: "Gustave Dore Bible Engravings (1866)",
  });
  const stats = finalizeAndWriteLeaf("art-dore.leaf", imp.source, [
    "# Source: Gustave Dore — La Sainte Bible Engravings (1866, 244 plates via andcross-studio/open-library)",
    "# Upstream: https://github.com/andcross-studio/open-library",
    "# License: Public Domain / CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/)",
  ]);
  console.log(
    `  [OK] art-dore.leaf                    notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes} audit=${stats.artSummary}`,
  );
}

// ---------- 3. CCEL ThML Commentaries & Church Fathers (existing Rust thml.rs!) ----------

async function buildCcelThmlWorks(): Promise<void> {
  console.log("\n=== Wave 1C: CCEL ThML Commentaries & Church Fathers (PD) ===");
  const referenceVerses = loadReferenceVerses();

  // 3a. J. C. Ryle — Expository Thoughts on Matthew (single file)
  {
    const url = "https://ccel.org/ccel/ryle/matthew.xml";
    const xml = await fetchCached(url, "ccel_ryle_matthew.xml");
    const imp = importToLeaf(xml, {
      format: "thml",
      by: "source:jc-ryle",
      title: "J. C. Ryle — Expository Thoughts on Matthew",
      extraTags: ["expository"],
      referenceVerses,
    });
    const stats = finalizeAndWriteLeaf("ryle-matthew.leaf", imp.source, [
      "# Source: J. C. Ryle — Expository Thoughts on the Gospels: Matthew (CCEL ThML XML)",
      `# Upstream: ${url}`,
      "# License: Public Domain (https://creativecommons.org/publicdomain/mark/1.0/)",
    ]);
    console.log(
      `  [OK] ryle-matthew.leaf                notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes} audit=${stats.artSummary}`,
    );
  }

  // 3b. Augustine — Tractates on John & 1 John (npnf107.xml)
  {
    const url = "https://ccel.org/ccel/schaff/npnf107.xml";
    const xml = await fetchCached(url, "ccel_npnf107.xml");
    const imp = importToLeaf(xml, {
      format: "thml",
      by: "source:augustine",
      title: "Augustine — Homilies on John & 1 John",
      extraTags: ["patristic"],
      referenceVerses,
    });
    const stats = shardLeafDocumentByBook(
      "augustine-john",
      "Augustine — Homilies on John & 1 John",
      "source:augustine",
      imp.source,
      {
        source: "St. Augustine — Tractates on the Gospel of John & Homilies on 1 John (NPNF1-07)",
        upstream: url,
        license: "Public Domain (CCEL ThML XML, Schaff NPNF) (https://creativecommons.org/publicdomain/mark/1.0/)",
      },
    );
    console.log(
      `  [OK] augustine-john/                  books=${String(stats.books).padStart(2)} notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes} artifacts=${stats.artifacts}`,
    );
  }

  // 3c. Augustine — Expositions on the Psalms (npnf108.xml — chapter scripCom + numbered verse paras)
  {
    const url = "https://ccel.org/ccel/schaff/npnf108.xml";
    const xml = await fetchCached(url, "ccel_npnf108.xml");
    const artifacts: unknown[] = [];
    // Split on `<scripCom ... osisRef="Bible:Ps.N" />` markers
    const scRe = /<scripCom\b[^>]*osisRef="Bible:Ps\.(\d+)"[^>]*\/?>/gi;
    const markers: { ps: number; idx: number; end: number }[] = [];
    let m: RegExpExecArray | null;
    while ((m = scRe.exec(xml)) !== null) {
      markers.push({ ps: Number(m[1]), idx: m.index, end: m.index + m[0].length });
    }
    for (let i = 0; i < markers.length; i++) {
      const cur = markers[i]!;
      if (cur.ps < 1 || cur.ps > 150) continue;
      const chunkEnd = i + 1 < markers.length ? markers[i + 1]!.idx : xml.length;
      const chunk = xml
        .slice(cur.end, chunkEnd)
        .replace(/<note\b[^>]*>[\s\S]*?<\/note>/gi, "")
        .replace(/<pb\b[^>]*\/?>/gi, "")
        .replace(/<scripRef\b[^>]*osisRef="Bible:([^"]+)"[^>]*>([\s\S]*?)<\/scripRef>/gi, (_rm, osis: string, inner: string) => {
          const canon = normalizeOsisRef(osis.split(/\s+/)[0] ?? osis);
          return canon ? `[[${canon}]]` : cleanProse(inner);
        });
      const pRe = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
      const verseBuckets = new Map<string, string[]>();
      let pm: RegExpExecArray | null;
      while ((pm = pRe.exec(chunk)) !== null) {
        const text = cleanProse(pm[1]!);
        if (text.length < 35) continue;
        // Look for an explicit anchor to this Psalm (e.g. `[[PSA.2.1]]`)
        const vm = text.match(new RegExp(`\\[\\[PSA\\.${cur.ps}\\.(\\d+)\\]\\]`));
        const ref = vm && parseRef(`PSA.${cur.ps}.${vm[1]}`) ? `PSA.${cur.ps}.${vm[1]}` : `PSA.${cur.ps}`;
        const list = verseBuckets.get(ref) ?? [];
        list.push(text);
        verseBuckets.set(ref, list);
      }
      for (const [ref, paras] of verseBuckets) {
        const merged = paras.join("\n\n");
        if (merged.length < 40) continue;
        artifacts.push({
          kind: "note",
          ref,
          text: merged,
          tags: ["patristic", "psalms"],
        });
      }
    }
    const imp = importToLeaf(JSON.stringify({ artifacts }), {
      format: "json",
      by: "source:augustine",
      title: "Augustine — Expositions on the Psalms",
      referenceVerses,
    });
    const stats = finalizeAndWriteLeaf("augustine-psalms.leaf", imp.source, [
      "# Source: St. Augustine — Expositions on the Book of Psalms (NPNF1-08, CCEL ThML XML)",
      `# Upstream: ${url}`,
      "# License: Public Domain (CCEL ThML XML, Schaff NPNF) (https://creativecommons.org/publicdomain/mark/1.0/)",
    ]);
    console.log(
      `  [OK] augustine-psalms.leaf            notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes} audit=${stats.artSummary}`,
    );
  }

  // 3d. John Chrysostom — Homilies on Matthew, Acts, Romans, John & Hebrews (npnf110, 111, 114)
  {
    const vols = [
      { id: "npnf110", url: "https://ccel.org/ccel/schaff/npnf110.xml" },
      { id: "npnf111", url: "https://ccel.org/ccel/schaff/npnf111.xml" },
      { id: "npnf114", url: "https://ccel.org/ccel/schaff/npnf114.xml" },
    ];
    const perBookBodies = new Map<string, string[]>();
    for (const v of vols) {
      const xml = await fetchCached(v.url, `ccel_${v.id}.xml`);
      const imp = importToLeaf(xml, {
        format: "thml",
        by: "source:chrysostom",
        title: "John Chrysostom — Homilies",
        extraTags: ["patristic"],
        referenceVerses,
      });
      for (const bk of ["MAT", "JHN", "ACT", "ROM", "HEB"]) {
        const sliced = extractBookScript(imp.source, bk).text;
        if (!sliced.trim()) continue;
        const bodyStart = sliced.indexOf("@");
        if (bodyStart >= 0) {
          const list = perBookBodies.get(bk) ?? [];
          list.push(sliced.slice(bodyStart));
          perBookBodies.set(bk, list);
        }
      }
    }
    const bookName = new Map(getBooksCatalog().map((b) => [b.code, b.name]));
    const dirAbs = path.join(LEAF_ROOT, "chrysostom-homilies");
    if (fs.existsSync(dirAbs)) {
      for (const f of fs.readdirSync(dirAbs)) {
        if (f.endsWith(".leaf")) fs.unlinkSync(path.join(dirAbs, f));
      }
    }
    let totalNotes = 0;
    let totalBytes = 0;
    let totalArtifacts = 0;
    for (const [bk, chunks] of perBookBodies) {
      const name = bookName.get(bk) ?? bk;
      const raw = `title "John Chrysostom — Homilies on ${name}"\nv11n eng\nby source:chrysostom\n\n${chunks.join("\n\n")}\n`;
      const stats = finalizeAndWriteLeaf(`chrysostom-homilies/${bk}.leaf`, raw, [
        `# Source: St. John Chrysostom — Homilies on ${name} (NPNF1-10/11/14, CCEL ThML XML)`,
        "# Upstream: https://ccel.org/ccel/schaff/npnf110.xml",
        "# License: Public Domain (CCEL ThML XML, Schaff NPNF) (https://creativecommons.org/publicdomain/mark/1.0/)",
      ]);
      totalNotes += stats.notes;
      totalBytes += stats.bytes;
      totalArtifacts += stats.artifacts;
    }
    console.log(
      `  [OK] chrysostom-homilies/             books=${String(perBookBodies.size).padStart(2)} notes=${String(totalNotes).padStart(5)} bytes=${totalBytes} artifacts=${totalArtifacts}`,
    );
  }
}

// ---------- 4. Rashi on the Torah (PD via Sefaria API v3 — 1st Jewish OT commentary!) ----------

const TORAH_BOOKS: readonly { code: string; name: string; sefaria: string; chapters: number }[] = [
  { code: "GEN", name: "Genesis", sefaria: "Genesis", chapters: 50 },
  { code: "EXO", name: "Exodus", sefaria: "Exodus", chapters: 40 },
  { code: "LEV", name: "Leviticus", sefaria: "Leviticus", chapters: 27 },
  { code: "NUM", name: "Numbers", sefaria: "Numbers", chapters: 36 },
  { code: "DEU", name: "Deuteronomy", sefaria: "Deuteronomy", chapters: 34 },
];

async function buildRashiTorah(): Promise<void> {
  console.log("\n=== Wave 1C: Rashi on the Torah (PD via Sefaria API) ===");
  const entries: { ref: string; text: string; tags: string[] }[] = [];

  const RASHI_PD_VERSION = encodeURIComponent(
    "Pentateuch with Rashi's commentary by M. Rosenbaum and A.M. Silbermann, 1929-1934",
  );
  for (const bk of TORAH_BOOKS) {
    // Explicitly pin the Public Domain Rosenbaum & Silbermann 1929-1934 English edition
    const url = `https://www.sefaria.org/api/v3/texts/Rashi_on_${bk.sefaria}?version=english|${RASHI_PD_VERSION}`;
    const raw = await fetchCached(url, `sefaria_rashi_pd_${bk.code}.json`);
    const data = JSON.parse(raw) as { versions?: { license?: string; versionTitle?: string; text?: unknown[][][] }[] };
    const ver = data.versions?.[0];
    if (!ver || (ver.license && !/public domain/i.test(ver.license))) {
      throw new Error(`Rashi ${bk.code}: unexpected non-PD version (${ver?.versionTitle} / ${ver?.license})`);
    }
    const chapters = ver.text ?? [];
    for (let chIdx = 0; chIdx < chapters.length; chIdx++) {
      const verses = chapters[chIdx];
      if (!Array.isArray(verses)) continue;
      for (let vIdx = 0; vIdx < verses.length; vIdx++) {
        const comments = verses[vIdx];
        if (!Array.isArray(comments) || comments.length === 0) continue;
        const refCandidate = `${bk.code}.${chIdx + 1}.${vIdx + 1}`;
        const parsed = parseRef(refCandidate);
        if (!parsed) continue;
        const paras: string[] = [];
        for (const c of comments) {
          if (typeof c !== "string") continue;
          const cleaned = cleanProse(c);
          if (cleaned) paras.push(cleaned);
        }
        if (paras.length === 0) continue;
        entries.push({
          ref: parsed.canonical,
          text: paras.join("\n\n"),
          tags: ["rashi", "torah", "jewish-exegesis"],
        });
      }
    }
  }

  const stats = writeShardedNotesByBook(
    "rashi-torah",
    "Rashi's Commentary on the Torah",
    "source:rashi",
    {
      source: "Rashi on the Torah (Rosenbaum & Silbermann 1929–1934 translation via Sefaria)",
      upstream: "https://www.sefaria.org/Rashi_on_Genesis",
      license: "Public Domain (https://creativecommons.org/publicdomain/mark/1.0/)",
    },
    entries,
  );
  console.log(
    `  [OK] rashi-torah/                     books=${String(stats.books).padStart(2)} notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes} artifacts=${stats.artifacts}`,
  );
}

// ---------- 5. Flagship Tier 3 Treatise Inversions (CCEL ThML XML -> Rust `treatise`) ----------

function thmlToCleanTreatiseMarkdown(xml: string): string {
  const bodyStart = xml.indexOf("<ThML.body");
  const bodyEnd = xml.lastIndexOf("</ThML.body>");
  let body = bodyStart >= 0 && bodyEnd > bodyStart ? xml.slice(bodyStart, bodyEnd) : xml;

  const bookNameByCode = new Map(getBooksCatalog().map((b) => [b.code, b.name]));
  const osisToHuman = (osisRaw: string): string | null => {
    const first = osisRaw.split(/\s+/)[0] ?? osisRaw;
    const canon = normalizeOsisRef(first);
    if (!canon) return null;
    const p = parseRef(canon);
    if (!p || !p.chapter || !p.verseStart) return null;
    const bName = bookNameByCode.get(p.book) ?? p.book;
    if (p.endChapter && p.endChapter !== p.chapter && p.verseEnd) {
      return `${bName} ${p.chapter}:${p.verseStart}-${p.endChapter}:${p.verseEnd}`;
    }
    if (p.verseEnd && p.verseEnd !== p.verseStart) {
      return `${bName} ${p.chapter}:${p.verseStart}-${p.verseEnd}`;
    }
    return `${bName} ${p.chapter}:${p.verseStart}`;
  };

  // Strip backmatter index divisions
  body = body.replace(/<div1\b[^>]*title="[^"]*Index[^"]*"[^>]*>[\s\S]*?<\/div1>/gi, "");

  // Preserve citation refs inside <note> elements (common in Athanasius, Bunyan, Augustine),
  // while discarding prose editorial footnotes.
  body = body.replace(/<note\b[^>]*>([\s\S]*?)<\/note>/gi, (_m, inner: string) => {
    const refs: string[] = [];
    const seen = new Set<string>();
    const sr = /<scripRef\b[^>]*osisRef="Bible:([^"]+)"[^>]*>/gi;
    let rm: RegExpExecArray | null;
    while ((rm = sr.exec(inner)) !== null) {
      const h = osisToHuman(rm[1]!);
      if (h && !seen.has(h)) {
        seen.add(h);
        refs.push(h);
      }
    }
    return refs.length > 0 ? ` (${refs.join("; ")}) ` : "";
  });

  // Preserve explicit <div1/div2 title="..."> headings for treatise chapter breadcrumbs & chains
  body = body
    .replace(/<div1\b[^>]*title="([^"]+)"[^>]*>/gi, (_m, t: string) => `\n\n# ${cleanProse(t)}\n\n`)
    .replace(/<div2\b[^>]*title="([^"]+)"[^>]*>/gi, (_m, t: string) => `\n\n## ${cleanProse(t)}\n\n`)
    .replace(/<pb\b[^>]*\/?>/gi, "")
    .replace(/<scripRef\b[^>]*osisRef="Bible:([^"]+)"[^>]*>([\s\S]*?)<\/scripRef>/gi, (_m, osis: string, inner: string) => {
      const h = osisToHuman(osis);
      return h ? ` ${h} ` : ` ${cleanProse(inner)} `;
    })
    .replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, (_m, t: string) => `\n\n# ${cleanProse(t)}\n\n`)
    .replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, (_m, t: string) => `\n\n## ${cleanProse(t)}\n\n`)
    .replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, (_m, t: string) => `\n\n### ${cleanProse(t)}\n\n`)
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n");

  const lines: string[] = [];
  for (const rawLine of body.split("\n")) {
    const cleaned = cleanProse(rawLine);
    if (!cleaned) {
      if (lines.length > 0 && lines[lines.length - 1] !== "") lines.push("");
      continue;
    }
    lines.push(cleaned);
  }
  return lines.join("\n").trim();
}

const TREATISE_SPECS: readonly {
  id: string;
  url: string;
  by: string;
  title: string;
  sharded: boolean;
  tags: string[];
}[] = [
  {
    id: "calvin-institutes",
    url: "https://ccel.org/ccel/calvin/institutes.xml",
    by: "source:john-calvin",
    title: "Calvin's Institutes of the Christian Religion (Scripture Index)",
    sharded: true,
    tags: ["institutes", "treatise"],
  },
  {
    id: "augustine-confessions",
    url: "https://ccel.org/ccel/schaff/npnf101.xml",
    by: "source:augustine",
    title: "Augustine's Confessions & Letters (Scripture Index)",
    sharded: false,
    tags: ["confessions", "patristic", "treatise"],
  },
  {
    id: "athanasius-incarnation",
    url: "https://ccel.org/ccel/athanasius/incarnation.xml",
    by: "source:athanasius",
    title: "Athanasius — On the Incarnation (Scripture Index)",
    sharded: false,
    tags: ["incarnation", "patristic", "treatise"],
  },
  {
    id: "bunyan-pilgrims-progress",
    url: "https://ccel.org/ccel/bunyan/pilgrim.xml",
    by: "source:john-bunyan",
    title: "Bunyan's The Pilgrim's Progress (Scripture Index)",
    sharded: false,
    tags: ["pilgrims-progress", "treatise"],
  },
  {
    id: "edwards-religious-affections",
    url: "https://ccel.org/ccel/edwards/affections.xml",
    by: "source:jonathan-edwards",
    title: "Jonathan Edwards — Religious Affections (Scripture Index)",
    sharded: false,
    tags: ["affections", "treatise"],
  },
  {
    id: "luther-bondage-of-the-will",
    url: "https://ccel.org/ccel/luther/bondage.xml",
    by: "source:luther",
    title: "Martin Luther — The Bondage of the Will (Scripture Index)",
    sharded: false,
    tags: ["bondage-of-the-will", "treatise"],
  },
  {
    id: "owen-mortification-of-sin",
    url: "https://ccel.org/ccel/owen/mort.xml",
    by: "source:john-owen",
    title: "John Owen — The Mortification of Sin (Scripture Index)",
    sharded: false,
    tags: ["mortification-of-sin", "treatise"],
  },
];

async function buildTreatises(): Promise<void> {
  console.log("\n=== Wave 1C: Flagship Tier 3 Treatise Inversions (CCEL XML -> Rust treatise) ===");
  for (const spec of TREATISE_SPECS) {
    const xml = await fetchCached(spec.url, `ccel_treatise_${spec.id}.xml`);
    const md = thmlToCleanTreatiseMarkdown(xml);
    const imp = importToLeaf(md, {
      format: "treatise",
      by: spec.by,
      title: spec.title,
      extraTags: spec.tags,
    });
    if (spec.sharded) {
      const stats = shardLeafDocumentByBook(spec.id, spec.title, spec.by, imp.source, {
        source: `${spec.title} (CCEL ThML XML, Tier 3 Treatise Inversion)`,
        upstream: spec.url,
        license: "Public Domain (CCEL ThML XML) (https://creativecommons.org/publicdomain/mark/1.0/)",
      });
      console.log(
        `  [OK] ${(spec.id + "/").padEnd(32)} books=${String(stats.books).padStart(2)} notes=${String(stats.notes).padStart(5)} xrefs=${String(stats.xrefs).padStart(5)} chains=${String(stats.chains).padStart(4)} bytes=${stats.bytes} artifacts=${stats.artifacts}`,
      );
    } else {
      const stats = finalizeAndWriteLeaf(`${spec.id}.leaf`, imp.source, [
        `# Source: ${spec.title} (CCEL ThML XML, Tier 3 Treatise Inversion)`,
        `# Upstream: ${spec.url}`,
        `# License: Public Domain (CCEL ThML XML) (https://creativecommons.org/publicdomain/mark/1.0/)`,
      ]);
      console.log(
        `  [OK] ${(spec.id + ".leaf").padEnd(32)} notes=${String(stats.notes).padStart(5)} xrefs=${String(stats.xrefs).padStart(5)} chains=${String(stats.chains).padStart(4)} bytes=${stats.bytes} audit=${stats.artSummary}`,
      );
    }
  }
}

async function main(): Promise<void> {
  await initInterleafWasm();
  if (shouldRun("catena")) await upgradeCatenaLukeJohn();
  if (shouldRun("dore")) await buildArtDore();
  if (shouldRun("ccel")) await buildCcelThmlWorks();
  if (shouldRun("rashi")) await buildRashiTorah();
  if (shouldRun("treatise")) await buildTreatises();
  console.log("\nWave 1C complete.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
