import { formatDocument } from "./format";
import {
  parseDocument,
  type Artifact,
  type Blame,
  type ChainDef,
  type Diagnostic,
  type DocHeader,
  type MarkArtifact,
  type NoteArtifact,
  type ParsedDocument,
  type ReadArtifact,
  type RuleDef,
  type XrefArtifact,
} from "./parser";
import { compareCanonicalRef } from "./query";

export interface LeafSourceFile {
  readonly name: string;
  readonly source: string;
}

export type OrderMode = "canonical" | "chronological" | "recent" | "date-added" | "date-modified";

export interface CommitHistorySnapshot {
  readonly timestampSec: number;
  readonly source: string;
}

export interface CombineOptions {
  readonly title?: string;
  readonly by?: string;
  readonly date?: string;
  readonly extraTags?: readonly string[];
  readonly tagFromFilename?: boolean;
  readonly dedupe?: boolean;
  readonly order?: OrderMode;
  readonly commitHistory?: readonly CommitHistorySnapshot[];
}

export interface CombineResult {
  readonly source: string;
  readonly added: number;
  readonly skippedDuplicates: number;
  readonly filesMerged: number;
}

export function normalizeTag(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) return null;
  const prefixed = /^[a-z]/.test(cleaned) ? cleaned : `t-${cleaned}`;
  return `#${prefixed}`;
}

export function tagFromFilename(filename: string): string | null {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  const stem = base.replace(/\.[^.]+$/, "");
  return normalizeTag(stem);
}

/**
 * Composes one or more `.leaf` files into a single queryable/renderable `ParsedDocument`
 * without mutating any underlying file. Each artifact, chain, rule, and diagnostic carries
 * `sourceFile` so multi-file layers remain traceable while single-file usage stays zero-overhead.
 */
export function mergeDocuments(files: readonly LeafSourceFile[]): ParsedDocument {
  if (files.length === 0) {
    return {
      header: { title: null, v11n: "eng", by: null, date: null },
      artifacts: [],
      chains: [],
      rules: [],
      diagnostics: [],
    };
  }

  let primaryHeader: DocHeader | null = null;
  const artifacts: Artifact[] = [];
  const chains: ChainDef[] = [];
  const rules: RuleDef[] = [];
  const diagnostics: Diagnostic[] = [];

  for (const file of files) {
    const doc = parseDocument(file.source);
    if (!primaryHeader) primaryHeader = doc.header;

    for (const a of doc.artifacts) {
      artifacts.push({
        ...a,
        id: `${file.name}:${a.id}`,
        sourceFile: file.name,
      });
    }
    for (const c of doc.chains) {
      chains.push({ ...c, sourceFile: file.name });
    }
    for (const r of doc.rules) {
      rules.push({ ...r, sourceFile: file.name });
    }
    for (const d of doc.diagnostics) {
      diagnostics.push({ ...d, sourceFile: file.name });
    }
  }

  return {
    header: primaryHeader ?? { title: null, v11n: "eng", by: null, date: null },
    artifacts,
    chains,
    rules,
    diagnostics,
  };
}

function escapeQuoted(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function buildMetaParts(
  blame: Blame,
  headerBy: string,
  headerDate: string | null,
  extra?: { rel?: string | null; plan?: string | null; tr?: string | null; includeDate?: boolean },
): string {
  const parts: string[] = [];
  if (extra?.rel && extra.rel !== "see") parts.push(`rel ${extra.rel}`);
  if (extra?.plan) parts.push(`plan "${escapeQuoted(extra.plan)}"`);
  if (blame.by && blame.by !== headerBy) parts.push(`by ${blame.by}`);
  if (blame.verifiedBy) {
    parts.push(`verified ${blame.verifiedBy}${blame.verifiedDate ? ` ${blame.verifiedDate}` : ""}`);
  }
  if (extra?.includeDate !== false && blame.date && blame.date !== headerDate) {
    parts.push(`date ${blame.date}`);
  }
  if (extra?.tr) parts.push(`tr ${extra.tr}`);
  return parts.length > 0 ? ` [${parts.join(", ")}]` : "";
}

function mergeTags(base: readonly string[], extra: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...base, ...extra]) {
    const t = normalizeTag(raw);
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

interface BlockBucket {
  marks: MarkArtifact[];
  xrefs: XrefArtifact[];
  notes: NoteArtifact[];
  reads: ReadArtifact[];
  firstOrder: number;
}

function extractRefBlocksRaw(source: string): Map<string, string> {
  const map = new Map<string, string>();
  let curRef: string | null = null;
  let buf: string[] = [];
  const flush = () => {
    if (curRef) {
      const prev = map.get(curRef);
      const body = buf.join("\n").trim();
      map.set(curRef, prev ? `${prev}\n${body}` : body);
    }
    buf = [];
  };
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!line.startsWith(" ") && !line.startsWith("\t") && trimmed) {
      flush();
      if (trimmed.startsWith("@")) {
        curRef = trimmed.slice(1).trim();
      } else {
        curRef = null;
      }
      continue;
    }
    if (curRef) buf.push(line);
  }
  flush();
  return map;
}

function bucketDates(b: BlockBucket): { earliest: string; latest: string } {
  const dates: string[] = [];
  for (const r of b.reads) dates.push(r.date);
  for (const m of b.marks) {
    if (m.blame.date) dates.push(m.blame.date);
    if (m.blame.verifiedDate) dates.push(m.blame.verifiedDate);
  }
  for (const x of b.xrefs) {
    if (x.blame.date) dates.push(x.blame.date);
    if (x.blame.verifiedDate) dates.push(x.blame.verifiedDate);
  }
  for (const n of b.notes) {
    if (n.blame.date) dates.push(n.blame.date);
    if (n.blame.verifiedDate) dates.push(n.blame.verifiedDate);
  }
  if (dates.length === 0) return { earliest: "", latest: "" };
  dates.sort();
  return { earliest: dates[0], latest: dates[dates.length - 1] };
}

function sortBlockRefs(
  refs: string[],
  buckets: ReadonlyMap<string, BlockBucket>,
  mode: OrderMode,
  commitHistory?: readonly CommitHistorySnapshot[],
): string[] {
  if (mode === "canonical") {
    return [...refs].sort(compareCanonicalRef);
  }

  // Compute per-@REF commit first-seen & last-modified timestamps when commit history is available
  const firstSeenSec = new Map<string, number>();
  const lastModSec = new Map<string, number>();
  if (commitHistory && commitHistory.length > 0) {
    const prevBodies = new Map<string, string>();
    for (const snap of commitHistory) {
      const blocks = extractRefBlocksRaw(snap.source);
      for (const [ref, body] of blocks) {
        if (!firstSeenSec.has(ref)) firstSeenSec.set(ref, snap.timestampSec);
        if (prevBodies.get(ref) !== body) {
          lastModSec.set(ref, snap.timestampSec);
          prevBodies.set(ref, body);
        }
      }
    }
  }

  return [...refs].sort((a, b) => {
    const ba = buckets.get(a)!;
    const bb = buckets.get(b)!;
    const da = bucketDates(ba);
    const db = bucketDates(bb);

    if (mode === "chronological") {
      if (da.earliest !== db.earliest) {
        if (!da.earliest) return 1;
        if (!db.earliest) return -1;
        return da.earliest.localeCompare(db.earliest);
      }
      return compareCanonicalRef(a, b);
    }

    if (mode === "recent") {
      if (da.latest !== db.latest) {
        if (!da.latest) return 1;
        if (!db.latest) return -1;
        return db.latest.localeCompare(da.latest);
      }
      return compareCanonicalRef(a, b);
    }

    if (mode === "date-added") {
      const ta = firstSeenSec.get(a);
      const tb = firstSeenSec.get(b);
      if (ta !== undefined && tb !== undefined && ta !== tb) return ta - tb;
      if (da.earliest !== db.earliest) {
        if (!da.earliest) return 1;
        if (!db.earliest) return -1;
        return da.earliest.localeCompare(db.earliest);
      }
      return ba.firstOrder - bb.firstOrder;
    }

    // date-modified: most recently modified passage first
    const ma = lastModSec.get(a);
    const mb = lastModSec.get(b);
    if (ma !== undefined && mb !== undefined && ma !== mb) return mb - ma;
    if (da.latest !== db.latest) {
      if (!da.latest) return 1;
      if (!db.latest) return -1;
      return db.latest.localeCompare(da.latest);
    }
    return bb.firstOrder - ba.firstOrder;
  });
}

/**
 * Reorders a single `.leaf` document cleanly according to the selected `OrderMode`:
 * - `canonical`: Genesis -> Revelation (Scripture order)
 * - `chronological`: oldest recorded date -> newest
 * - `recent`: newest recorded date -> oldest
 * - `date-added`: oldest first-seen commit / earliest date -> newest
 * - `date-modified`: most recently edited commit / latest date -> oldest
 */
export function orderDocument(
  source: string,
  mode: OrderMode,
  commitHistory?: readonly CommitHistorySnapshot[],
): string {
  return combineDocumentsToSource([{ name: "study.leaf", source }], {
    dedupe: true,
    order: mode,
    commitHistory,
  }).source;
}

/**
 * Collapses one or more `.leaf` files into ONE canonical, deduplicated single `.leaf` file
 * ordered by canonical Scripture reference (or another `OrderMode`) — preserving strict per-statement
 * provenance (`by`, `verified`, `date`, `tr`, `plan`, `rel`) and optionally tagging statements from each file.
 */
export function combineDocumentsToSource(
  files: readonly LeafSourceFile[],
  options: CombineOptions = {},
): CombineResult {
  const parsedList = files.map((f) => ({ file: f, doc: parseDocument(f.source) }));
  const firstHeader = parsedList[0]?.doc.header;

  const headerTitle = options.title ?? firstHeader?.title ?? null;
  const headerV11n = firstHeader?.v11n ?? "eng";
  const headerBy = options.by ?? firstHeader?.by ?? "human:dylan";
  const headerDate = options.date ?? firstHeader?.date ?? null;
  const dedupe = options.dedupe !== false;
  const globalExtraTags = (options.extraTags ?? [])
    .map((t) => normalizeTag(t))
    .filter((t): t is string => t !== null);

  let nextOrder = 0;
  const buckets = new Map<string, BlockBucket>();
  const getBucket = (ref: string): BlockBucket => {
    let b = buckets.get(ref);
    if (!b) {
      b = { marks: [], xrefs: [], notes: [], reads: [], firstOrder: nextOrder++ };
      buckets.set(ref, b);
    }
    return b;
  };

  const seenMarks = new Set<string>();
  const seenXrefs = new Set<string>();
  const seenNotes = new Set<string>();
  const seenReads = new Set<string>();
  const seenChains = new Set<string>();
  const seenRules = new Set<string>();

  const chains: ChainDef[] = [];
  const rules: RuleDef[] = [];
  let added = 0;
  let skippedDuplicates = 0;

  for (const { file, doc } of parsedList) {
    const fileTag = options.tagFromFilename ? tagFromFilename(file.name) : null;
    const perFileTags = fileTag ? [...globalExtraTags, fileTag] : globalExtraTags;

    for (const a of doc.artifacts) {
      // Skip synthetic xrefs generated by `chain` blocks (serialized via `chains` below).
      if (a.kind === "xref" && a.id.startsWith("chain:")) continue;

      if (a.kind === "mark") {
        const tags = mergeTags(a.tags, perFileTags);
        const key = `${a.ref}|${a.style}|${a.quote ?? ""}|${a.tr ?? ""}|${a.blame.by}|${tags.join(",")}`;
        if (dedupe && seenMarks.has(key)) {
          skippedDuplicates++;
          continue;
        }
        seenMarks.add(key);
        getBucket(a.ref).marks.push({ ...a, tags });
        added++;
      } else if (a.kind === "xref") {
        const key = `${a.from}|${a.bidirectional ? "<->" : "->"}|${a.to}|${a.rel}|${a.blame.by}`;
        if (dedupe && seenXrefs.has(key)) {
          skippedDuplicates++;
          continue;
        }
        seenXrefs.add(key);
        getBucket(a.from).xrefs.push(a);
        added++;
      } else if (a.kind === "note") {
        const tags = mergeTags(a.tags, perFileTags);
        const key = `${a.ref}|${a.text.trim()}|${a.blame.by}`;
        if (dedupe && seenNotes.has(key)) {
          skippedDuplicates++;
          continue;
        }
        seenNotes.add(key);
        getBucket(a.ref).notes.push({ ...a, tags });
        added++;
      } else if (a.kind === "read") {
        const key = `${a.ref}|${a.date}|${a.plan ?? ""}|${a.tr ?? ""}|${a.blame.by}`;
        if (dedupe && seenReads.has(key)) {
          skippedDuplicates++;
          continue;
        }
        seenReads.add(key);
        getBucket(a.ref).reads.push(a);
        added++;
      }
    }

    for (const c of doc.chains) {
      const key = `${c.name}|${c.rel}|${c.refs.join("->")}|${c.blame.by}`;
      if (dedupe && seenChains.has(key)) {
        skippedDuplicates++;
        continue;
      }
      seenChains.add(key);
      chains.push(c);
      added++;
    }

    for (const r of doc.rules) {
      const tags = r.style ? mergeTags(r.tags, perFileTags) : r.tags;
      const key = `${r.name}|${r.whereExpr}|${r.style ?? ""}|${r.applyTags.join(",")}|${r.blame.by}`;
      if (dedupe && seenRules.has(key)) {
        skippedDuplicates++;
        continue;
      }
      seenRules.add(key);
      rules.push({ ...r, tags });
      added++;
    }
  }

  const source = serializeLeafDocument({
    header: {
      title: headerTitle,
      v11n: headerV11n,
      by: headerBy,
      date: headerDate,
    },
    buckets,
    chains,
    rules,
    order: options.order ?? "canonical",
    commitHistory: options.commitHistory,
    formatFn: formatDocument,
  });

  return {
    source,
    added,
    skippedDuplicates,
    filesMerged: files.length,
  };
}

export interface SerializeLeafInput {
  readonly header: DocHeader;
  readonly buckets?: ReadonlyMap<string, BlockBucket>;
  readonly marks?: readonly MarkArtifact[];
  readonly xrefs?: readonly XrefArtifact[];
  readonly notes?: readonly NoteArtifact[];
  readonly reads?: readonly ReadArtifact[];
  readonly chains: readonly ChainDef[];
  readonly rules: readonly RuleDef[];
  readonly order?: OrderMode;
  readonly commitHistory?: readonly CommitHistorySnapshot[];
  readonly formatFn?: (source: string) => string;
}

/**
 * Single-source-of-truth canonical `.leaf` document serializer shared by
 * `combineDocumentsToSource`, `orderDocument`, and 3-way GitHub `mergeLeafForSync`.
 */
export function serializeLeafDocument(input: SerializeLeafInput): string {
  const headerTitle = input.header.title;
  const headerV11n = input.header.v11n || "eng";
  const headerBy = input.header.by || "human:reader";
  const headerDate = input.header.date;

  let buckets: ReadonlyMap<string, BlockBucket>;
  if (input.buckets) {
    buckets = input.buckets;
  } else {
    const built = new Map<string, BlockBucket>();
    let nextOrder = 0;
    const getBucket = (ref: string): BlockBucket => {
      let b = built.get(ref);
      if (!b) {
        b = { marks: [], xrefs: [], notes: [], reads: [], firstOrder: nextOrder++ };
        built.set(ref, b);
      }
      return b;
    };
    for (const m of input.marks ?? []) getBucket(m.ref).marks.push(m);
    for (const x of input.xrefs ?? []) getBucket(x.from).xrefs.push(x);
    for (const n of input.notes ?? []) getBucket(n.ref).notes.push(n);
    for (const r of input.reads ?? []) getBucket(r.ref).reads.push(r);
    buckets = built;
  }

  const lines: string[] = [];
  if (headerTitle) lines.push(`title "${escapeQuoted(headerTitle)}"`);
  lines.push(`v11n ${headerV11n}`);
  lines.push(`by ${headerBy}`);
  if (headerDate) lines.push(`date ${headerDate}`);

  const sortedRefs = sortBlockRefs([...buckets.keys()], buckets, input.order ?? "canonical", input.commitHistory);
  for (const ref of sortedRefs) {
    const b = buckets.get(ref)!;
    lines.push("");
    lines.push(`@${ref}`);

    // Compact `read` entries grouped by (plan, tr, blame)
    const readGroups = new Map<string, { dates: string[]; sample: ReadArtifact }>();
    for (const r of b.reads) {
      const gk = `${r.plan ?? ""}|${r.tr ?? ""}|${r.blame.by}|${r.blame.verifiedBy ?? ""}`;
      let g = readGroups.get(gk);
      if (!g) {
        g = { dates: [], sample: r };
        readGroups.set(gk, g);
      }
      if (!g.dates.includes(r.date)) g.dates.push(r.date);
    }
    for (const g of readGroups.values()) {
      g.dates.sort();
      const meta = buildMetaParts(g.sample.blame, headerBy, headerDate, {
        plan: g.sample.plan,
        tr: g.sample.tr,
        includeDate: false,
      });
      lines.push(`  read ${g.dates.join(", ")}${meta}`);
    }

    for (const m of b.marks) {
      const quoteStr = m.quote ? ` "${escapeQuoted(m.quote)}"` : "";
      const tagStr = m.tags.length > 0 ? ` ${m.tags.join(" ")}` : "";
      const meta = buildMetaParts(m.blame, headerBy, headerDate, { tr: m.tr });
      lines.push(`  mark ${m.style}${quoteStr}${tagStr}${meta}`);
    }

    // Group xrefs with identical arrow/rel/blame into compact comma lists
    const xrefGroups = new Map<string, { targets: string[]; sample: XrefArtifact }>();
    for (const x of b.xrefs) {
      const gk = `${x.bidirectional ? "<->" : "->"}|${x.rel}|${x.blame.by}|${x.blame.verifiedBy ?? ""}|${x.blame.verifiedDate ?? ""}|${x.blame.date ?? ""}`;
      let g = xrefGroups.get(gk);
      if (!g) {
        g = { targets: [], sample: x };
        xrefGroups.set(gk, g);
      }
      if (!g.targets.includes(x.to)) g.targets.push(x.to);
    }
    for (const g of xrefGroups.values()) {
      const arrow = g.sample.bidirectional ? "<->" : "->";
      const meta = buildMetaParts(g.sample.blame, headerBy, headerDate, { rel: g.sample.rel });
      lines.push(`  xref ${arrow} ${g.targets.join(", ")}${meta}`);
    }

    for (const n of b.notes) {
      const tagStr = n.tags.length > 0 ? ` ${n.tags.join(" ")}` : "";
      const meta = buildMetaParts(n.blame, headerBy, headerDate);
      const isMultiline = n.text.includes("\n") || n.text.includes('"');
      if (isMultiline) {
        lines.push(`  note:${tagStr}${meta}`);
        for (const nl of n.text.split(/\r?\n/)) {
          lines.push(nl.trim() ? `    ${nl.trim()}` : "");
        }
      } else {
        lines.push(`  note "${escapeQuoted(n.text)}"${tagStr}${meta}`);
      }
    }
  }

  for (const c of input.chains) {
    const meta = buildMetaParts(c.blame, headerBy, headerDate, { rel: c.rel });
    lines.push("");
    lines.push(`chain "${escapeQuoted(c.name)}"${meta}`);
    lines.push(`  ${c.refs.join(" -> ")}`);
  }

  for (const r of input.rules) {
    const meta = buildMetaParts(r.blame, headerBy, headerDate);
    lines.push("");
    lines.push(`rule "${escapeQuoted(r.name)}"${meta}`);
    lines.push(`  where ${r.whereExpr}`);
    if (r.style) {
      const tagStr = r.tags.length > 0 ? ` ${r.tags.join(" ")}` : "";
      lines.push(`  mark ${r.style}${tagStr}`);
    }
    if (r.applyTags.length > 0) {
      lines.push(`  tag ${r.applyTags.join(" ")}`);
    }
  }

  const raw = `${lines.join("\n").trimEnd()}\n`;
  return input.formatFn ? input.formatFn(raw) : raw;
}
