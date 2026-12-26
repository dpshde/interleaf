#!/usr/bin/env bun
/**
 * Wave 1 Open `.leaf` Library Builder (zero-scrape structured archives & APIs).
 *
 * Uses Interleaf's single-source-of-truth Rust WASM engine (`interleaf-core` +
 * `interleaf-import`) for 100% of reference parsing, `v11n: eng` validation,
 * formatting, and strict zero-diagnostic verification.
 *
 * Usage:
 *   bun run scripts/pipe-wave1.ts --out-dir=../interleaf-library [targets...]
 *
 * Targets:
 *   symbolics | eusebian | bcp | topics | places | theographic | easton | all
 */

import fs from "node:fs";
import path from "node:path";
import { parseRef } from "../src/core/bible";
import { formatDocument } from "../src/core/format";
import { importToLeaf } from "../src/core/importers";
import { parseDocument } from "../src/core/parser";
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

async function fetchCached(url: string, cacheKey: string): Promise<string> {
  const safe = cacheKey.replace(/[^a-zA-Z0-9._-]/g, "_");
  const cachePath = path.join(CACHE_DIR, safe);
  if (fs.existsSync(cachePath)) {
    return fs.readFileSync(cachePath, "utf8");
  }
  const res = await fetch(url, {
    headers: { "User-Agent": "InterleafLibraryBuilder/1.0 (https://github.com/dpshde/interleaf-library)" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const text = await res.text();
  fs.writeFileSync(cachePath, text, "utf8");
  return text;
}

function escapeQuoted(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\s+/g, " ").trim();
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
    .replace(/<[^>]+>/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeOsisRef(osis: string): string | null {
  const s = osis.trim();
  if (!s) return null;
  // OSIS range like "2Tim.3.15-2Tim.3.17" or "Gen.1.1-Gen.2.3"
  const dashIdx = s.indexOf("-");
  if (dashIdx > 0) {
    const lhs = s.slice(0, dashIdx).trim();
    const rhs = s.slice(dashIdx + 1).trim();
    const p1 = parseRef(lhs.replace(/\./g, " "));
    const p2 = parseRef(rhs.replace(/\./g, " "));
    if (p1 && p2 && p1.book === p2.book) {
      if (p1.chapter && p2.chapter && p1.chapter === p2.chapter && p1.verseStart && p2.verseStart) {
        if (p1.verseStart === p2.verseStart) return `${p1.book}.${p1.chapter}.${p1.verseStart}`;
        if (p1.verseStart < p2.verseStart) return `${p1.book}.${p1.chapter}.${p1.verseStart}-${p2.verseStart}`;
      }
      if (p1.chapter && p2.chapter && p1.chapter < p2.chapter && p1.verseStart && p2.verseStart) {
        const range = `${p1.book}.${p1.chapter}.${p1.verseStart}-${p2.chapter}.${p2.verseStart}`;
        if (parseRef(range)) return range;
      }
      if (p1.chapter && p2.chapter && !p1.verseStart && !p2.verseStart && p1.chapter < p2.chapter) {
        const range = `${p1.book}.${p1.chapter}-${p2.chapter}`;
        if (parseRef(range)) return range;
      }
    }
    if (p1) return p1.canonical;
  }
  const direct = parseRef(s) ?? parseRef(s.replace(/\./g, " "));
  return direct ? direct.canonical : null;
}

function finalizeAndWriteLeaf(
  relPath: string,
  rawLeaf: string,
  headerComments: readonly string[],
): { notes: number; xrefs: number; chains: number; bytes: number } {
  const formattedBody = formatDocument(rawLeaf);
  const full = `${headerComments.join("\n")}\n${formattedBody}`;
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
  return { notes, xrefs, chains: doc.chains.length, bytes: Buffer.byteLength(formatted, "utf8") };
}

function writeShardedNotesByBook(
  packDir: string,
  titleBase: string,
  by: string,
  headerMeta: { source: string; upstream: string; license: string },
  entries: readonly { ref: string; text: string; tags?: string[]; by?: string }[],
): { books: number; notes: number; bytes: number } {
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
    bookCount++;
  }
  return { books: bookCount, notes: totalNotes, bytes: totalBytes };
}

// ---------- 1. symbolics.dev Confessions & Catechisms (CC0) ----------

interface SymbolicsSegment {
  text?: string;
  proofs?: string[];
  refs?: { printed?: string; osis?: string[] }[];
}

interface SymbolicsDoc {
  id: string;
  kind: string;
  title: string;
  year?: number | null;
  questions?: { number: number; question: string; answer: string; segments?: SymbolicsSegment[] }[];
  chapters?: {
    number: number;
    title?: string;
    paragraphs?: { number: number; text: string; segments?: SymbolicsSegment[] }[];
  }[];
}

const SYMBOLICS_PACKS: readonly {
  docId: string;
  packId: string;
  title: string;
  by: string;
  year: string;
}[] = [
  {
    docId: "wsc",
    packId: "westminster_shorter_catechism",
    title: "Westminster Shorter Catechism (1647)",
    by: "source:westminster-shorter-catechism",
    year: "1647",
  },
  {
    docId: "lbcf1689",
    packId: "london_baptist_1689",
    title: "Second London Baptist Confession of Faith (1689)",
    by: "source:london-baptist-1689",
    year: "1689",
  },
  {
    docId: "augsburg1530",
    packId: "augsburg_confession",
    title: "Augsburg Confession (1530)",
    by: "source:augsburg-confession",
    year: "1530",
  },
  {
    docId: "spurgeon1855",
    packId: "spurgeon_catechism",
    title: "Spurgeon's Catechism (1855)",
    by: "source:spurgeon-catechism",
    year: "1855",
  },
  {
    docId: "aoc1680",
    packId: "orthodox_catechism_1680",
    title: "An Orthodox Catechism (1680)",
    by: "source:orthodox-catechism-1680",
    year: "1680",
  },
  {
    docId: "nhcf1833",
    packId: "new_hampshire_confession",
    title: "New Hampshire Confession of Faith (1833)",
    by: "source:new-hampshire-confession",
    year: "1833",
  },
];

function extractSegmentProofRefs(seg: SymbolicsSegment): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const r of seg.refs ?? []) {
    for (const osis of r.osis ?? []) {
      const canon = normalizeOsisRef(osis);
      if (canon && !seen.has(canon)) {
        seen.add(canon);
        out.push(canon);
      }
    }
  }
  if (out.length === 0) {
    for (const p of seg.proofs ?? []) {
      const parsed = parseRef(p);
      if (parsed && !seen.has(parsed.canonical)) {
        seen.add(parsed.canonical);
        out.push(parsed.canonical);
      }
    }
  }
  return out;
}

function buildCreedJsonFromSymbolics(doc: SymbolicsDoc, yearStr: string): string {
  const data: unknown[] = [];
  if (Array.isArray(doc.questions) && doc.questions.length > 0) {
    for (const q of doc.questions) {
      const proofs: { Id: number; References: string[] }[] = [];
      let withProofs = "";
      let pid = 0;
      for (const seg of q.segments ?? []) {
        const refs = extractSegmentProofRefs(seg);
        const segText = cleanProse(seg.text ?? "");
        if (withProofs && segText && !/^[,.;:!?]/.test(segText)) withProofs += " ";
        withProofs += segText;
        if (refs.length > 0) {
          pid++;
          withProofs += `[${pid}]`;
          proofs.push({ Id: pid, References: refs });
        }
      }
      if (proofs.length === 0) continue;
      data.push({
        Number: q.number,
        Question: cleanProse(q.question),
        Answer: cleanProse(q.answer),
        AnswerWithProofs: withProofs,
        Proofs: proofs,
      });
    }
  } else if (Array.isArray(doc.chapters) && doc.chapters.length > 0) {
    for (const ch of doc.chapters) {
      const sections: unknown[] = [];
      for (const p of ch.paragraphs ?? []) {
        const proofs: { Id: number; References: string[] }[] = [];
        let withProofs = "";
        let pid = 0;
        for (const seg of p.segments ?? []) {
          const refs = extractSegmentProofRefs(seg);
          const segText = cleanProse(seg.text ?? "");
          if (withProofs && segText && !/^[,.;:!?]/.test(segText)) withProofs += " ";
          withProofs += segText;
          if (refs.length > 0) {
            pid++;
            withProofs += `[${pid}]`;
            proofs.push({ Id: pid, References: refs });
          }
        }
        if (proofs.length === 0) continue;
        sections.push({
          Section: String(p.number),
          Content: cleanProse(p.text),
          ContentWithProofs: withProofs,
          Proofs: proofs,
        });
      }
      if (sections.length > 0) {
        data.push({
          Chapter: String(ch.number),
          Title: cleanProse(ch.title ?? `Chapter ${ch.number}`),
          Sections: sections,
        });
      }
    }
  }
  return JSON.stringify({
    Metadata: { Title: doc.title, Year: yearStr },
    Data: data,
  });
}

async function buildSymbolicsPacks(): Promise<void> {
  console.log("\n=== Batch 1A: symbolics.dev Confessions & Catechisms (CC0) ===");
  for (const spec of SYMBOLICS_PACKS) {
    const url = `https://symbolics.dev/api/v1/documents/${spec.docId}`;
    const raw = await fetchCached(url, `symbolics_${spec.docId}.json`);
    const doc = JSON.parse(raw) as SymbolicsDoc;
    const creedsJson = buildCreedJsonFromSymbolics(doc, spec.year);
    const imp = importToLeaf(creedsJson, {
      format: "creeds",
      by: spec.by,
      title: spec.title,
    });
    const stats = finalizeAndWriteLeaf(`${spec.packId}.leaf`, imp.source, [
      `# Source: ${spec.title} (symbolics.dev CC0)`,
      `# Upstream: ${url}`,
      `# License: CC0 1.0 / Public Domain (https://creativecommons.org/publicdomain/zero/1.0/)`,
    ]);
    console.log(
      `  [OK] ${spec.packId.padEnd(32)} notes=${String(stats.notes).padStart(5)} chains=${String(stats.chains).padStart(4)} bytes=${stats.bytes}`,
    );
  }
}

// ---------- 2. Eusebian Canons (~325 AD Gospel Parallels) ----------

interface EusebianSection {
  sectionNumber: number;
  from_reference: string;
  to_reference: string;
}

const CANON_ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"] as const;
const CANON_DESC: Record<number, string> = {
  1: "Four Gospels (Mat, Mrk, Luk, Jhn)",
  2: "Synoptic Gospels (Mat, Mrk, Luk)",
  3: "Mat, Luk, Jhn",
  4: "Mat, Mrk, Jhn",
  5: "Mat, Luk",
  6: "Mat, Mrk",
  7: "Mat, Jhn",
  8: "Luk, Mrk",
  9: "Luk, Jhn",
};

function eusebianSectionToCanonRef(sec: EusebianSection): string | null {
  const from = parseRef(sec.from_reference);
  const to = parseRef(sec.to_reference);
  if (!from || !to || from.book !== to.book) return from?.canonical ?? null;
  if (from.chapter && to.chapter && from.verseStart && to.verseStart) {
    if (from.chapter === to.chapter) {
      if (from.verseStart === to.verseStart) return `${from.book}.${from.chapter}.${from.verseStart}`;
      if (from.verseStart < to.verseStart) {
        const span = `${from.book}.${from.chapter}.${from.verseStart}-${to.verseStart}`;
        if (parseRef(span)) return span;
      }
      return `${from.book}.${from.chapter}.${from.verseStart}`;
    }
    if (from.chapter < to.chapter) {
      const span = `${from.book}.${from.chapter}.${from.verseStart}-${to.chapter}.${to.verseStart}`;
      if (parseRef(span)) return span;
    }
  }
  return from.canonical;
}

async function buildEusebianCanons(): Promise<void> {
  console.log("\n=== Batch 1B: Eusebian Canons (~325 AD) ===");
  const base = "https://raw.githubusercontent.com/adamb924/eusebian-canons/master/json";
  const sectionsRaw = await fetchCached(`${base}/sections.json`, "eusebian_sections.json");
  const sectionsByBook = JSON.parse(sectionsRaw) as Record<string, EusebianSection[]>;
  const refByBookSec = new Map<string, string>();
  for (const [bk, list] of Object.entries(sectionsByBook)) {
    for (const sec of list) {
      const canon = eusebianSectionToCanonRef(sec);
      if (canon) refByBookSec.set(`${bk}:${sec.sectionNumber}`, canon);
    }
  }

  const edgeSet = new Set<string>();
  const xrefsByFrom = new Map<string, Set<string>>();
  const chains: { name: string; refs: string[] }[] = [];
  const bookOrder = ["MAT", "MRK", "LUK", "JHN"] as const;

  for (let c = 1; c <= 9; c++) {
    const raw = await fetchCached(`${base}/canon${c}.json`, `eusebian_canon${c}.json`);
    const rows = JSON.parse(raw) as Record<string, number>[];
    let rowIdx = 0;
    for (const row of rows) {
      const refs: string[] = [];
      const seenInRow = new Set<string>();
      for (const bk of bookOrder) {
        const secNum = row[bk];
        if (typeof secNum !== "number") continue;
        const r = refByBookSec.get(`${bk}:${secNum}`);
        if (r && !seenInRow.has(r)) {
          seenInRow.add(r);
          refs.push(r);
        }
      }
      if (refs.length < 2) continue;
      rowIdx++;
      for (let i = 0; i < refs.length; i++) {
        for (let j = i + 1; j < refs.length; j++) {
          const a = refs[i]!;
          const b = refs[j]!;
          const key = a < b ? `${a}|${b}` : `${b}|${a}`;
          if (edgeSet.has(key)) continue;
          edgeSet.add(key);
          const from = a < b ? a : b;
          const to = a < b ? b : a;
          const set = xrefsByFrom.get(from) ?? new Set<string>();
          set.add(to);
          xrefsByFrom.set(from, set);
        }
      }
      if (c <= 4) {
        chains.push({
          name: `Eusebian Canon ${CANON_ROMAN[c - 1]} #${rowIdx} (${CANON_DESC[c]})`,
          refs,
        });
      }
    }
  }

  const lines: string[] = [
    `title "Eusebian Canons (~325 AD) — Gospel Parallels"`,
    `v11n eng`,
    `by source:eusebius-of-caesarea`,
    "",
  ];
  for (const [from, tos] of xrefsByFrom) {
    lines.push(`@${from}`);
    lines.push(`  xref <-> ${[...tos].sort().join(", ")} [rel parallel]`);
    lines.push("");
  }
  for (const ch of chains) {
    lines.push(`chain "${escapeQuoted(ch.name)}" [rel parallel]`);
    lines.push(`  ${ch.refs.join(" -> ")}`);
    lines.push("");
  }

  const stats = finalizeAndWriteLeaf("eusebian-canons.leaf", lines.join("\n"), [
    "# Source: Eusebian Canons (~325 AD) — Ammonian Sections & Gospel Parallel Tables",
    "# Upstream: https://github.com/adamb924/eusebian-canons",
    "# License: Public Domain (ancient canon tables of Eusebius of Caesarea, c. 325 AD) (https://creativecommons.org/publicdomain/mark/1.0/)",
  ]);
  console.log(
    `  [OK] eusebian-canons                  xrefs=${String(stats.xrefs).padStart(5)} chains=${String(stats.chains).padStart(4)} bytes=${stats.bytes}`,
  );
}

// ---------- 3. Book of Common Prayer Daily Office Lectionary (PD / MIT JSON) ----------

interface DailyOfficeEntry {
  year?: string;
  season?: string;
  week?: string;
  day?: string;
  title?: string;
  psalms?: { morning?: string[]; evening?: string[] };
  lessons?: {
    first?: string;
    second?: string;
    gospel?: string;
    morning?: { first?: string; second?: string };
    evening?: { first?: string; second?: string };
  };
}

function parseLectionaryPsalmRef(raw: string): string | null {
  const cleaned = raw
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  const firstPart = cleaned.split(/[;,]/)[0]?.trim() ?? "";
  if (!firstPart) return null;
  const candidate = /^(?:ps|psa)/i.test(firstPart) ? firstPart : `Psalm ${firstPart}`;
  return parseRef(candidate)?.canonical ?? null;
}

function parseLectionaryLessonRef(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\([^)]*\)/g, "")
    .replace(/[–—]/g, "-")
    .replace(/\s+or\s+.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  // Take primary reference before semicolon/comma if compound (e.g. "Isa 1:1-9, 16-20")
  const primary = cleaned.split(/[;,]/)[0]?.trim() ?? "";
  return parseRef(primary)?.canonical ?? null;
}

async function buildBcpDailyOffice(): Promise<void> {
  console.log("\n=== Batch 1B: BCP Daily Office Lectionary ===");
  const base = "https://raw.githubusercontent.com/reubenlillie/daily-office/master/json/readings";
  const sources = [
    { file: "dol-year-1.json", prefix: "Year 1" },
    { file: "dol-year-2.json", prefix: "Year 2" },
    { file: "dol-holy-days.json", prefix: "Holy Day" },
  ] as const;

  const lines: string[] = [
    `title "Book of Common Prayer — Daily Office Lectionary"`,
    `v11n eng`,
    `by source:bcp-daily-office`,
    "",
  ];
  const usedNames = new Map<string, number>();

  for (const src of sources) {
    const raw = await fetchCached(`${base}/${src.file}`, `bcp_${src.file}`);
    const items = JSON.parse(raw) as DailyOfficeEntry[];
    for (const item of items) {
      const refs: string[] = [];
      const seen = new Set<string>();
      const pushRef = (r: string | null) => {
        if (r && !seen.has(r)) {
          seen.add(r);
          refs.push(r);
        }
      };

      // Lessons first, then morning/evening psalms
      if (item.lessons) {
        pushRef(parseLectionaryLessonRef(item.lessons.first));
        pushRef(parseLectionaryLessonRef(item.lessons.second));
        pushRef(parseLectionaryLessonRef(item.lessons.gospel));
        pushRef(parseLectionaryLessonRef(item.lessons.morning?.first));
        pushRef(parseLectionaryLessonRef(item.lessons.morning?.second));
        pushRef(parseLectionaryLessonRef(item.lessons.evening?.first));
        pushRef(parseLectionaryLessonRef(item.lessons.evening?.second));
      }
      for (const p of item.psalms?.morning ?? []) pushRef(parseLectionaryPsalmRef(p));
      for (const p of item.psalms?.evening ?? []) pushRef(parseLectionaryPsalmRef(p));

      if (refs.length < 2) continue;
      const baseLabel = item.title
        ? `${src.prefix} — ${item.title}`
        : `${src.prefix} — ${[item.week ?? item.season, item.day].filter(Boolean).join(" · ")}`;
      const cleanLabel = baseLabel.replace(/\s+/g, " ").trim();
      const n = (usedNames.get(cleanLabel) ?? 0) + 1;
      usedNames.set(cleanLabel, n);
      const finalName = n === 1 ? cleanLabel : `${cleanLabel} (${n})`;

      lines.push(`chain "${escapeQuoted(finalName)}"`);
      lines.push(`  ${refs.join(" -> ")}`);
      lines.push("");
    }
  }

  const stats = finalizeAndWriteLeaf("bcp-daily-office.leaf", lines.join("\n"), [
    "# Source: Book of Common Prayer (1979) — Daily Office Lectionary (Year 1, Year 2, Holy Days)",
    "# Upstream: https://github.com/reubenlillie/daily-office",
    "# License: Public Domain (1979 BCP text & lectionary; MIT JSON via reubenlillie/daily-office) (https://creativecommons.org/publicdomain/mark/1.0/)",
  ]);
  console.log(
    `  [OK] bcp-daily-office                 chains=${String(stats.chains).padStart(4)} bytes=${stats.bytes}`,
  );
}

// ---------- 4. OpenBible.info Topical Bible (CC BY 4.0) ----------

function bbcccvvvToCanon(idStr: string, bookByNum: readonly string[]): string | null {
  const s = idStr.trim();
  if (s.length !== 8 || !/^\d{8}$/.test(s)) return null;
  const b = Number(s.slice(0, 2));
  const c = Number(s.slice(2, 5));
  const v = Number(s.slice(5, 8));
  const code = bookByNum[b - 1];
  if (!code || c <= 0 || v <= 0) return null;
  return `${code}.${c}.${v}`;
}

function titleCaseTopic(raw: string): string {
  return raw
    .trim()
    .split(/\s+/)
    .map((w) => (w.length > 0 ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
}

async function buildOpenBibleTopics(): Promise<void> {
  console.log("\n=== Batch 1B: OpenBible.info Topical Bible (CC BY 4.0) ===");
  const url = "https://a.openbible.info/data/topic-votes.txt";
  const raw = await fetchCached(url, "openbible_topic_votes.txt");
  const bookByNum = getBooksCatalog()
    .slice(0, 66)
    .map((b) => b.code);

  const MIN_VOTES = 25;
  const MAX_REFS_PER_TOPIC = 12;
  const topicsMap = new Map<string, { ref: string; votes: number }[]>();

  for (const line of raw.split("\n")) {
    if (!line || line.startsWith("Topic\t") || line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length < 4) continue;
    const topic = cols[0]!.trim();
    const startId = cols[1]!.trim();
    const endId = cols[2]!.trim();
    const votes = Number(cols[3]!.trim());
    if (!topic || !Number.isFinite(votes) || votes < MIN_VOTES) continue;

    const startCanon = bbcccvvvToCanon(startId, bookByNum);
    if (!startCanon) continue;
    let ref = startCanon;
    if (endId) {
      const endCanon = bbcccvvvToCanon(endId, bookByNum);
      if (endCanon && endCanon !== startCanon) {
        const p1 = parseRef(startCanon);
        const p2 = parseRef(endCanon);
        if (p1 && p2 && p1.book === p2.book && p1.chapter && p2.chapter && p1.verseStart && p2.verseStart) {
          const candidate =
            p1.chapter === p2.chapter && p1.verseStart < p2.verseStart
              ? `${p1.book}.${p1.chapter}.${p1.verseStart}-${p2.verseStart}`
              : p1.chapter < p2.chapter
                ? `${p1.book}.${p1.chapter}.${p1.verseStart}-${p2.chapter}.${p2.verseStart}`
                : startCanon;
          if (parseRef(candidate)) ref = candidate;
        }
      }
    }
    if (!parseRef(ref)) continue;
    const arr = topicsMap.get(topic) ?? [];
    arr.push({ ref, votes });
    topicsMap.set(topic, arr);
  }

  const lines: string[] = [
    `title "OpenBible.info Topical Bible (Top Voted)"`,
    `v11n eng`,
    `by source:openbible-topics`,
    "",
  ];

  const sortedTopics = [...topicsMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  for (const [topic, rows] of sortedTopics) {
    rows.sort((a, b) => b.votes - a.votes);
    const refs: string[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.ref)) continue;
      seen.add(r.ref);
      refs.push(r.ref);
      if (refs.length >= MAX_REFS_PER_TOPIC) break;
    }
    if (refs.length < 2) continue;
    lines.push(`chain "${escapeQuoted(titleCaseTopic(topic))}"`);
    lines.push(`  ${refs.join(" -> ")}`);
    lines.push("");
  }

  const stats = finalizeAndWriteLeaf("openbible-topics.leaf", lines.join("\n"), [
    "# Source: OpenBible.info Topical Bible (top 12 verses per topic, votes >= 25)",
    `# Upstream: ${url}`,
    "# License: CC BY 4.0 (OpenBible.info) (https://creativecommons.org/licenses/by/4.0/)",
  ]);
  console.log(
    `  [OK] openbible-topics                 chains=${String(stats.chains).padStart(4)} bytes=${stats.bytes}`,
  );
}

// ---------- 5. OpenBible.info Bible Geocoding Data (CC BY 4.0) ----------

interface GeoModern {
  id: string;
  friendly_id: string;
  lonlat?: string;
  type?: string;
}

interface GeoAncient {
  id: string;
  friendly_id: string;
  extra?: string;
  identifications?: {
    class?: string;
    description?: string;
    id?: string;
    score?: { vote_total?: number; time_total?: number };
  }[];
}

function formatLonLat(lonlat: string | undefined): string | null {
  if (!lonlat) return null;
  const parts = lonlat.split(",").map((x) => Number(x.trim()));
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  const [lon, lat] = parts as [number, number];
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(4)}°${ns}, ${Math.abs(lon).toFixed(4)}°${ew}`;
}

async function buildOpenBiblePlaces(): Promise<void> {
  console.log("\n=== Batch 1B: OpenBible.info Bible Geocoding (CC BY 4.0) ===");
  const base = "https://raw.githubusercontent.com/openbibleinfo/Bible-Geocoding-Data/main/data";
  const [modernRaw, ancientRaw] = await Promise.all([
    fetchCached(`${base}/modern.jsonl`, "openbible_geo_modern.jsonl"),
    fetchCached(`${base}/ancient.jsonl`, "openbible_geo_ancient.jsonl"),
  ]);

  const modernById = new Map<string, GeoModern>();
  for (const line of modernRaw.split("\n")) {
    if (!line.trim()) continue;
    const m = JSON.parse(line) as GeoModern;
    if (m.id) modernById.set(m.id, m);
  }

  // Group place summaries by canonical verse ref so each verse gets 1 crisp geographic note
  const placesByVerse = new Map<string, string[]>();
  const seenVersePlace = new Set<string>();

  for (const line of ancientRaw.split("\n")) {
    if (!line.trim()) continue;
    const a = JSON.parse(line) as GeoAncient;
    let osises: string[] = [];
    let fallbackIds: string[] = [];
    if (a.extra) {
      try {
        const ex = JSON.parse(a.extra) as { osises?: string[]; identifications?: string[] };
        osises = ex.osises ?? [];
        fallbackIds = ex.identifications ?? [];
      } catch {
        // ignore
      }
    }
    if (osises.length === 0) continue;

    const topId = (a.identifications ?? [])[0];
    const mod = topId?.id ? modernById.get(topId.id) : undefined;
    const modName =
      mod?.friendly_id ??
      (topId?.description ? cleanProse(topId.description) : fallbackIds[0] ?? "");
    const coords = formatLonLat(mod?.lonlat);
    const kind = mod?.type ?? topId?.class ?? "";
    const metaParts = [kind, coords].filter(Boolean).join(" · ");

    const displayPlace = a.friendly_id.replace(/\s+\d+$/, "").trim();
    let summary = displayPlace;
    if (modName && modName.toLowerCase() !== displayPlace.toLowerCase()) {
      summary += ` — ${modName}`;
    }
    if (metaParts) {
      summary += ` (${metaParts})`;
    }
    summary = cleanProse(summary);
    if (!summary) continue;

    for (const osis of osises) {
      const canon = normalizeOsisRef(osis);
      if (!canon) continue;
      const dedup = `${canon}|${displayPlace}|${modName}`;
      if (seenVersePlace.has(dedup)) continue;
      seenVersePlace.add(dedup);
      const list = placesByVerse.get(canon) ?? [];
      list.push(summary);
      placesByVerse.set(canon, list);
    }
  }

  const entries: { ref: string; text: string; tags: string[] }[] = [];
  for (const [ref, placeLines] of placesByVerse) {
    placeLines.sort((a, b) => a.localeCompare(b));
    entries.push({
      ref,
      text: placeLines.join("\n"),
      tags: ["geography", "places"],
    });
  }

  const stats = writeShardedNotesByBook(
    "openbible-places",
    "OpenBible.info Bible Places & Geography",
    "source:openbible-places",
    {
      source: "OpenBible.info Bible Geocoding Data",
      upstream: "https://github.com/openbibleinfo/Bible-Geocoding-Data",
      license: "CC BY 4.0 (OpenBible.info) (https://creativecommons.org/licenses/by/4.0/)",
    },
    entries,
  );
  console.log(
    `  [OK] openbible-places                 books=${String(stats.books).padStart(2)} notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes}`,
  );
}

// ---------- 6. Theographic Bible Chronology & Knowledge Graph (CC BY-SA 4.0) ----------

interface TheoRecord<T> {
  id: string;
  fields: T;
}

interface TheoVerse {
  osisRef?: string;
  people?: string[];
  places?: string[];
}

interface TheoEvent {
  title?: string;
  startDate?: string;
  duration?: string;
  verses?: string[];
  participants?: string[];
  locations?: string[];
}

interface TheoPerson {
  displayTitle?: string;
  name?: string;
}

interface TheoPlace {
  displayTitle?: string;
}

function formatYear(raw: string | undefined): string | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(-?\d{1,4})/);
  if (!m) return null;
  const y = Number(m[1]);
  if (!Number.isFinite(y) || y === 0) return null;
  return y < 0 ? `c. ${Math.abs(y)} BC` : `c. AD ${y}`;
}

function collapseConsecutiveCanonRefs(refs: readonly string[]): string[] {
  const parsed = refs
    .map((r) => ({ r, p: parseRef(r) }))
    .filter((x): x is { r: string; p: NonNullable<ReturnType<typeof parseRef>> } => Boolean(x.p));
  if (parsed.length === 0) return [];
  const bookIndex = new Map(getBooksCatalog().map((b, i) => [b.code, i]));
  parsed.sort(
    (a, b) =>
      (bookIndex.get(a.p.book) ?? 999) - (bookIndex.get(b.p.book) ?? 999) ||
      (a.p.chapter ?? 0) - (b.p.chapter ?? 0) ||
      (a.p.verseStart ?? 0) - (b.p.verseStart ?? 0),
  );
  const out: string[] = [];
  let i = 0;
  while (i < parsed.length) {
    const start = parsed[i]!.p;
    if (!start.chapter || !start.verseStart) {
      out.push(start.canonical);
      i++;
      continue;
    }
    let endV = start.verseEnd ?? start.verseStart;
    while (
      i + 1 < parsed.length &&
      parsed[i + 1]!.p.book === start.book &&
      parsed[i + 1]!.p.chapter === start.chapter &&
      parsed[i + 1]!.p.verseStart !== undefined &&
      parsed[i + 1]!.p.verseStart! <= endV + 1
    ) {
      i++;
      const nxt = parsed[i]!.p;
      endV = Math.max(endV, nxt.verseEnd ?? nxt.verseStart ?? endV);
    }
    const span =
      endV === start.verseStart
        ? `${start.book}.${start.chapter}.${start.verseStart}`
        : `${start.book}.${start.chapter}.${start.verseStart}-${endV}`;
    out.push(parseRef(span) ? span : start.canonical);
    i++;
  }
  return out;
}

async function buildTheographic(): Promise<void> {
  console.log("\n=== Batch 1B: Theographic Bible Chronology & People/Events (CC BY-SA 4.0) ===");
  const base = "https://raw.githubusercontent.com/robertrouse/theographic-bible-metadata/master/json";
  const [versesRaw, eventsRaw, peopleRaw, placesRaw] = await Promise.all([
    fetchCached(`${base}/verses.json`, "theo_verses.json"),
    fetchCached(`${base}/events.json`, "theo_events.json"),
    fetchCached(`${base}/people.json`, "theo_people.json"),
    fetchCached(`${base}/places.json`, "theo_places.json"),
  ]);

  const verseById = new Map<string, string>();
  for (const rec of JSON.parse(versesRaw) as TheoRecord<TheoVerse>[]) {
    if (!rec.fields.osisRef) continue;
    const canon = normalizeOsisRef(rec.fields.osisRef);
    if (canon) verseById.set(rec.id, canon);
  }
  const personById = new Map<string, string>();
  for (const rec of JSON.parse(peopleRaw) as TheoRecord<TheoPerson>[]) {
    const label = cleanProse(rec.fields.displayTitle ?? rec.fields.name ?? "");
    if (label) personById.set(rec.id, label);
  }
  const placeById = new Map<string, string>();
  for (const rec of JSON.parse(placesRaw) as TheoRecord<TheoPlace>[]) {
    const label = cleanProse(rec.fields.displayTitle ?? "");
    if (label) placeById.set(rec.id, label);
  }

  const entries: { ref: string; text: string; tags: string[] }[] = [];
  for (const rec of JSON.parse(eventsRaw) as TheoRecord<TheoEvent>[]) {
    const title = cleanProse(rec.fields.title ?? "");
    if (!title) continue;
    const verseRefs = (rec.fields.verses ?? [])
      .map((id) => verseById.get(id))
      .filter((x): x is string => Boolean(x));
    const spans = collapseConsecutiveCanonRefs(verseRefs);
    if (spans.length === 0) continue;

    const year = formatYear(rec.fields.startDate);
    const people = [...new Set((rec.fields.participants ?? []).map((id) => personById.get(id)).filter(Boolean))] as string[];
    const places = [...new Set((rec.fields.locations ?? []).map((id) => placeById.get(id)).filter(Boolean))] as string[];

    const lines: string[] = [year ? `${title} (${year})` : title];
    if (people.length > 0) lines.push(`People: ${people.slice(0, 10).join(", ")}${people.length > 10 ? "…" : ""}`);
    if (places.length > 0) lines.push(`Places: ${places.slice(0, 6).join(", ")}`);
    if (spans.length > 1) {
      lines.push(`Passages: ${spans.slice(0, 8).map((s) => `[[${s}]]`).join(", ")}`);
    }
    entries.push({
      ref: spans[0]!,
      text: lines.join("\n"),
      tags: ["chronology", "events"],
    });
  }

  const stats = writeShardedNotesByBook(
    "theographic",
    "Theographic Bible Events & Chronology",
    "source:theographic",
    {
      source: "Theographic Bible Metadata (Events, People & Places)",
      upstream: "https://github.com/robertrouse/theographic-bible-metadata",
      license: "CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/)",
    },
    entries,
  );
  console.log(
    `  [OK] theographic                      books=${String(stats.books).padStart(2)} notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes}`,
  );
}

// ---------- 7. Easton's Bible Dictionary (1897, PD / CC BY-SA 4.0 JSON) ----------

interface TheoEaston {
  termLabel?: string;
  dictLookup?: string;
  dictText?: string;
}

function convertEastonLinksAndExtractRefs(raw: string): { text: string; refs: string[] } {
  const refs: string[] = [];
  const seen = new Set<string>();
  // Theographic easton.json embeds links like `[Rev. 1:8](/rev#Rev.1.8)` or `[27-30](/exod#Exod.4.27)`
  const replaced = raw.replace(/\[([^\]]+)\]\(\/[^)#]+#([^)]+)\)/g, (_m, _label: string, anchor: string) => {
    const canon = normalizeOsisRef(anchor);
    if (canon) {
      if (!seen.has(canon)) {
        seen.add(canon);
        refs.push(canon);
      }
      return `[[${canon}]]`;
    }
    return _label;
  });
  // Clean any leftover markdown links without valid OSIS anchors, absorb triple brackets, & trim each paragraph
  const cleaned = cleanProse(
    replaced
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/\[+(\[\[[^\]]+\]\])\]+/g, "$1")
      .replace(/(\[\[[^\]]+\]\])\]+/g, "$1")
      .replace(/\[+(\[\[[^\]]+\]\])/g, "$1"),
  )
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text: cleaned, refs };
}

async function buildEastonsDictionary(): Promise<void> {
  console.log("\n=== Batch 1B: Easton's Bible Dictionary (1897) ===");
  const url = "https://raw.githubusercontent.com/robertrouse/theographic-bible-metadata/master/json/easton.json";
  const raw = await fetchCached(url, "theo_easton.json");
  const rows = JSON.parse(raw) as TheoRecord<TheoEaston>[];

  const entries: { ref: string; text: string; tags: string[] }[] = [];
  for (const rec of rows) {
    const term = cleanProse(rec.fields.termLabel ?? rec.fields.dictLookup ?? "");
    const bodyRaw = rec.fields.dictText ?? "";
    if (!term || !bodyRaw) continue;
    const { text, refs } = convertEastonLinksAndExtractRefs(bodyRaw);
    if (refs.length === 0 || text.length < 15) continue;
    // Anchor each dictionary article ONCE on its primary cited Scripture ref (no copy bloat)
    const clipped = text.length > 2400 ? `${text.slice(0, 2397).replace(/\s+\S*$/, "")}…` : text;
    entries.push({
      ref: refs[0]!,
      text: `${term} — ${clipped}`,
      tags: ["dictionary", "easton"],
    });
  }

  const stats = writeShardedNotesByBook(
    "eastons-dictionary",
    "Easton's Bible Dictionary (1897)",
    "source:eastons-dictionary",
    {
      source: "Easton's Bible Dictionary (1897, via Theographic Metadata)",
      upstream: "https://github.com/robertrouse/theographic-bible-metadata",
      license: "Public Domain text; CC BY-SA 4.0 link markup (https://creativecommons.org/licenses/by-sa/4.0/)",
    },
    entries,
  );
  console.log(
    `  [OK] eastons-dictionary               books=${String(stats.books).padStart(2)} notes=${String(stats.notes).padStart(5)} bytes=${stats.bytes}`,
  );
}

async function main(): Promise<void> {
  await initInterleafWasm();
  if (shouldRun("symbolics")) await buildSymbolicsPacks();
  if (shouldRun("eusebian")) await buildEusebianCanons();
  if (shouldRun("bcp")) await buildBcpDailyOffice();
  if (shouldRun("topics")) await buildOpenBibleTopics();
  if (shouldRun("places")) await buildOpenBiblePlaces();
  if (shouldRun("theographic")) await buildTheographic();
  if (shouldRun("easton")) await buildEastonsDictionary();
  console.log("\nWave 1A+1B complete.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
