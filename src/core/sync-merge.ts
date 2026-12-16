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
import { normalizeTag, serializeLeafDocument } from "./workspace";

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
      if (b && sigOf(b) === sigOf(l)) {
        counters.respectedDeletions++;
      } else {
        out.push(l);
        counters.keptLocal++;
      }
    } else if (!l && r) {
      if (b && sigOf(b) === sigOf(r)) {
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

/**
 * Semantic 3-way (or 2-way union) merge for `.leaf` files during GitHub sync.
 *
 * Delegates document serialization to `serializeLeafDocument` in `workspace.ts`
 * (single source of truth for `.leaf` output formatting).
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

  const marks = mergeKeyedMap(
    bIdx?.marks ?? null,
    lIdx.marks,
    rIdx.marks,
    markValSig,
    (l, r) => ({ ...l, tags: mergeTags(l.tags, r.tags), blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const xrefs = mergeKeyedMap(
    bIdx?.xrefs ?? null,
    lIdx.xrefs,
    rIdx.xrefs,
    xrefValSig,
    (l, r) => ({ ...l, blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const notes = mergeKeyedMap(
    bIdx?.notes ?? null,
    lIdx.notes,
    rIdx.notes,
    noteValSig,
    (l, r) => ({ ...l, tags: mergeTags(l.tags, r.tags), blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const reads = mergeKeyedMap(
    bIdx?.reads ?? null,
    lIdx.reads,
    rIdx.reads,
    readValSig,
    (l, r) => ({ ...l, blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const chains = mergeKeyedMap(
    bIdx?.chains ?? null,
    lIdx.chains,
    rIdx.chains,
    chainValSig,
    (l, r) => ({ ...l, blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );
  const rules = mergeKeyedMap(
    bIdx?.rules ?? null,
    lIdx.rules,
    rIdx.rules,
    ruleValSig,
    (l, r) => ({ ...l, tags: mergeTags(l.tags, r.tags), blame: mergeBlame(l.blame, r.blame) }),
    stats,
  );

  const header = mergeHeader(baseDoc?.header ?? null, localDoc.header, remoteDoc.header);
  const formatted = serializeLeafDocument({
    header,
    marks,
    xrefs,
    notes,
    reads,
    chains,
    rules,
    order: "canonical",
    formatFn,
  });

  return {
    merged: formatted,
    changed: norm(formatted) !== lNorm,
    strategy: baseDoc ? "merged-3way" : "merged-union",
    stats,
  };
}
