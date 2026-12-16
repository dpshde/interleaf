import {
  type Blame,
  type ChainDef,
  type DocHeader,
  type MarkArtifact,
  type NoteArtifact,
  parseDocument,
  type ReadArtifact,
  type RuleDef,
  type XrefArtifact,
} from "./parser";
import { compareCanonicalRef } from "./query";
import { normalizeTag } from "./workspace";

export interface LeafSyncMergeResult {
  readonly merged: string;
  readonly changed: boolean;
  readonly strategy: "identical" | "fast-forward-local" | "fast-forward-remote" | "merged-3way" | "merged-union";
  readonly stats: {
    readonly keptLocal: number;
    readonly keptRemote: number;
    readonly respectedDeletions: number;
  };
}

function escapeQuoted(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function mergeTags(a: readonly string[], b: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...a, ...b]) {
    const t = normalizeTag(raw);
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

function blameSig(b: Blame): string {
  return `${b.by}|${b.verifiedBy ?? ""}|${b.verifiedDate ?? ""}|${b.date ?? ""}`;
}

function mergeBlame(local: Blame, remote: Blame): Blame {
  // Never lose a human verification stamp if either side verified an ai:* proposal
  if (local.verifiedBy && !remote.verifiedBy) return local;
  if (remote.verifiedBy && !local.verifiedBy) return remote;
  if (local.verifiedBy && remote.verifiedBy) {
    if ((remote.verifiedDate ?? "") > (local.verifiedDate ?? "")) return remote;
    return local;
  }
  if (!local.date && remote.date) return { ...local, date: remote.date };
  return local;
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

function markKey(m: MarkArtifact): string {
  return `${m.ref}|${m.style}|${m.quote ?? ""}|${m.tr ?? ""}|${m.blame.by}`;
}

function markValSig(m: MarkArtifact): string {
  return `${m.tags.join(",")}|${blameSig(m.blame)}`;
}

function xrefKey(x: XrefArtifact): string {
  return `${x.from}|${x.bidirectional ? "<->" : "->"}|${x.to}|${x.rel}|${x.blame.by}`;
}

function xrefValSig(x: XrefArtifact): string {
  return blameSig(x.blame);
}

function noteKey(n: NoteArtifact): string {
  return `${n.ref}|${n.text.trim()}|${n.blame.by}`;
}

function noteValSig(n: NoteArtifact): string {
  return `${n.tags.join(",")}|${blameSig(n.blame)}`;
}

function readKey(r: ReadArtifact): string {
  return `${r.ref}|${r.date}|${r.plan ?? ""}|${r.tr ?? ""}|${r.blame.by}`;
}

function readValSig(r: ReadArtifact): string {
  return blameSig(r.blame);
}

function chainKey(c: ChainDef): string {
  return `${c.name}|${c.rel}|${c.refs.join("->")}|${c.blame.by}`;
}

function chainValSig(c: ChainDef): string {
  return blameSig(c.blame);
}

function ruleKey(r: RuleDef): string {
  return `${r.name}|${r.whereExpr}|${r.style ?? ""}|${r.applyTags.join(",")}|${r.blame.by}`;
}

function ruleValSig(r: RuleDef): string {
  return `${r.tags.join(",")}|${blameSig(r.blame)}`;
}

function mergeKeyedMap<T>(
  baseMap: ReadonlyMap<string, T> | null,
  localMap: ReadonlyMap<string, T>,
  remoteMap: ReadonlyMap<string, T>,
  sigOf: (item: T) => string,
  combineBoth: (local: T, remote: T) => T,
  counters: { keptLocal: number; keptRemote: number; respectedDeletions: number },
): T[] {
  const keys = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);
  const out: T[] = [];

  for (const key of keys) {
    const l = localMap.get(key);
    const r = remoteMap.get(key);
    const b = baseMap?.get(key);

    if (l && r) {
      out.push(combineBoth(l, r));
    } else if (l && !r) {
      // Present locally, absent remotely
      if (b && sigOf(b) === sigOf(l)) {
        // Unchanged locally and deleted remotely -> respect remote deletion
        counters.respectedDeletions++;
      } else {
        out.push(l);
        counters.keptLocal++;
      }
    } else if (!l && r) {
      // Present remotely, absent locally
      if (b && sigOf(b) === sigOf(r)) {
        // Unchanged remotely and deleted locally -> respect local deletion
        counters.respectedDeletions++;
      } else {
        out.push(r);
        counters.keptRemote++;
      }
    }
  }
  return out;
}

function mergeHeader(base: DocHeader | null, local: DocHeader, remote: DocHeader): DocHeader {
  const pick = <K extends keyof DocHeader>(field: K): DocHeader[K] => {
    if (!base) return local[field] ?? remote[field];
    const lChanged = local[field] !== base[field];
    const rChanged = remote[field] !== base[field];
    if (lChanged && !rChanged) return local[field];
    if (rChanged && !lChanged) return remote[field];
    return local[field] ?? remote[field];
  };
  return {
    title: pick("title"),
    v11n: pick("v11n") || "eng",
    by: pick("by") || "human:reader",
    date: pick("date"),
  };
}

interface Bucket {
  marks: MarkArtifact[];
  xrefs: XrefArtifact[];
  notes: NoteArtifact[];
  reads: ReadArtifact[];
}

/**
 * Semantic 3-way (or 2-way union) merge for `.leaf` files during GitHub sync.
 *
 * - Preserves concurrent highlights, margin notes, cross-references, read logs, chains, and rules.
 * - Respects intentional deletions on either device when `baseSource` is known.
 * - Preserves human `verified` provenance stamps if either device verified an `ai:*` proposal.
 * - Produces clean canonical `.leaf` output without Git conflict markers.
 */
export function mergeLeafForSync(
  localSource: string,
  remoteSource: string,
  baseSource: string | null,
  formatFn?: (source: string) => string,
): LeafSyncMergeResult {
  const norm = (s: string) => s.replace(/\r\n/g, "\n").trim();
  const lNorm = norm(localSource);
  const rNorm = norm(remoteSource);
  const bNorm = baseSource !== null ? norm(baseSource) : null;

  if (lNorm === rNorm) {
    return {
      merged: remoteSource,
      changed: false,
      strategy: "identical",
      stats: { keptLocal: 0, keptRemote: 0, respectedDeletions: 0 },
    };
  }
  if (bNorm !== null && lNorm === bNorm) {
    return {
      merged: remoteSource,
      changed: true,
      strategy: "fast-forward-remote",
      stats: { keptLocal: 0, keptRemote: 1, respectedDeletions: 0 },
    };
  }
  if (bNorm !== null && rNorm === bNorm) {
    return {
      merged: localSource,
      changed: false,
      strategy: "fast-forward-local",
      stats: { keptLocal: 1, keptRemote: 0, respectedDeletions: 0 },
    };
  }

  const baseDoc = baseSource !== null ? parseDocument(baseSource) : null;
  const localDoc = parseDocument(localSource);
  const remoteDoc = parseDocument(remoteSource);

  const indexDoc = (doc: ReturnType<typeof parseDocument>) => {
    const marks = new Map<string, MarkArtifact>();
    const xrefs = new Map<string, XrefArtifact>();
    const notes = new Map<string, NoteArtifact>();
    const reads = new Map<string, ReadArtifact>();
    const chains = new Map<string, ChainDef>();
    const rules = new Map<string, RuleDef>();

    for (const a of doc.artifacts) {
      if (a.kind === "xref" && a.id.startsWith("chain:")) continue;
      if (a.kind === "mark") marks.set(markKey(a), a);
      else if (a.kind === "xref") xrefs.set(xrefKey(a), a);
      else if (a.kind === "note") notes.set(noteKey(a), a);
      else if (a.kind === "read") reads.set(readKey(a), a);
    }
    for (const c of doc.chains) chains.set(chainKey(c), c);
    for (const r of doc.rules) rules.set(ruleKey(r), r);
    return { marks, xrefs, notes, reads, chains, rules };
  };

  const bIdx = baseDoc ? indexDoc(baseDoc) : null;
  const lIdx = indexDoc(localDoc);
  const rIdx = indexDoc(remoteDoc);

  const stats = { keptLocal: 0, keptRemote: 0, respectedDeletions: 0 };

  const mergedMarks = mergeKeyedMap(
    bIdx?.marks ?? null,
    lIdx.marks,
    rIdx.marks,
    markValSig,
    (l, r) => ({ ...l, tags: mergeTags(l.tags, r.tags), blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const mergedXrefs = mergeKeyedMap(
    bIdx?.xrefs ?? null,
    lIdx.xrefs,
    rIdx.xrefs,
    xrefValSig,
    (l, r) => ({ ...l, blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const mergedNotes = mergeKeyedMap(
    bIdx?.notes ?? null,
    lIdx.notes,
    rIdx.notes,
    noteValSig,
    (l, r) => ({ ...l, tags: mergeTags(l.tags, r.tags), blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const mergedReads = mergeKeyedMap(
    bIdx?.reads ?? null,
    lIdx.reads,
    rIdx.reads,
    readValSig,
    (l, r) => ({ ...l, blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const mergedChains = mergeKeyedMap(
    bIdx?.chains ?? null,
    lIdx.chains,
    rIdx.chains,
    chainValSig,
    (l, r) => ({ ...l, blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const mergedRules = mergeKeyedMap(
    bIdx?.rules ?? null,
    lIdx.rules,
    rIdx.rules,
    ruleValSig,
    (l, r) => ({ ...l, tags: mergeTags(l.tags, r.tags), blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );

  const header = mergeHeader(baseDoc?.header ?? null, localDoc.header, remoteDoc.header);
  const headerBy = header.by ?? "human:reader";
  const headerDate = header.date;

  const buckets = new Map<string, Bucket>();
  const getBucket = (ref: string): Bucket => {
    let b = buckets.get(ref);
    if (!b) {
      b = { marks: [], xrefs: [], notes: [], reads: [] };
      buckets.set(ref, b);
    }
    return b;
  };

  for (const m of mergedMarks) getBucket(m.ref).marks.push(m);
  for (const x of mergedXrefs) getBucket(x.from).xrefs.push(x);
  for (const n of mergedNotes) getBucket(n.ref).notes.push(n);
  for (const r of mergedReads) getBucket(r.ref).reads.push(r);

  const lines: string[] = [];
  if (header.title) lines.push(`title "${escapeQuoted(header.title)}"`);
  lines.push(`v11n ${header.v11n}`);
  lines.push(`by ${headerBy}`);
  if (headerDate) lines.push(`date ${headerDate}`);

  const sortedRefs = [...buckets.keys()].sort(compareCanonicalRef);
  for (const ref of sortedRefs) {
    const b = buckets.get(ref)!;
    lines.push("");
    lines.push(`@${ref}`);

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

  for (const c of mergedChains) {
    const meta = buildMetaParts(c.blame, headerBy, headerDate, { rel: c.rel });
    lines.push("");
    lines.push(`chain "${escapeQuoted(c.name)}"${meta}`);
    lines.push(`  ${c.refs.join(" -> ")}`);
  }

  for (const r of mergedRules) {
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

  const rawMerged = `${lines.join("\n").trimEnd()}\n`;
  const formatted = formatFn ? formatFn(rawMerged) : rawMerged;

  return {
    merged: formatted,
    changed: norm(formatted) !== lNorm,
    strategy: baseDoc ? "merged-3way" : "merged-union",
    stats,
  };
}
