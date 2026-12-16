/**
 * Pure, zero-DOM graph projection & open-format exporters for Interleaf (`/graph`).
 *
 * Strictly an optional UI extension: reads parsed `.leaf` documents and real
 * `SavedCommit` snapshots without modifying `.leaf` syntax or `interleaf-core`.
 *
 * Open-format outputs:
 * - Plain Mermaid (`flowchart` for xrefs/chains/links, `gitGraph` for version history)
 * - JSON Canvas v1.0 (`.canvas`, jsoncanvas.org) for Obsidian & OSS canvas tools
 */

import {
  BOOK_BY_CODE,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  type Testament,
  type Translation,
} from "../core/bible";
import {
  parseDocument,
  type Blame,
  type ChainDef,
  type MarkArtifact,
  type NoteArtifact,
  type ParsedDocument,
  type ReadArtifact,
  type XrefRel,
} from "../core/parser";
import { VERSE_BY_REF } from "../demo-provider";
import type { SavedCommit, SavedOverlayLayer } from "../storage";

export type NodeProvenance = "human" | "verified" | "ai" | "source";
export type XrefEdgeKind = "xref" | "chain" | "inline";
export type ProvenanceFilter = "all" | "trusted" | "ai" | "source";
export type EdgeKindFilter = "all" | XrefEdgeKind;
export type HopScope = "all" | "1" | "2";
export type GraphDirection = "LR" | "TB";

export interface XrefGraphEdge {
  readonly id: string;
  readonly kind: XrefEdgeKind;
  readonly fromRef: string;
  readonly toRef: string;
  readonly fromNodeId: string;
  readonly toNodeId: string;
  readonly bidirectional: boolean;
  readonly rel: XrefRel;
  readonly blame: Blame;
  readonly chainName?: string;
  readonly line: number;
}

export interface XrefGraphNode {
  readonly nodeId: string;
  readonly ref: string;
  readonly label: string;
  readonly book: string;
  readonly bookName: string;
  readonly testament: Testament;
  readonly chapterRef: string;
  readonly provenance: NodeProvenance;
  readonly marks: readonly MarkArtifact[];
  readonly notes: readonly NoteArtifact[];
  readonly reads: readonly ReadArtifact[];
  readonly chains: readonly ChainDef[];
  readonly outgoing: readonly XrefGraphEdge[];
  readonly incoming: readonly XrefGraphEdge[];
}

export interface XrefGraph {
  readonly nodes: readonly XrefGraphNode[];
  readonly nodeById: ReadonlyMap<string, XrefGraphNode>;
  readonly nodeByRef: ReadonlyMap<string, XrefGraphNode>;
  readonly edges: readonly XrefGraphEdge[];
  readonly totalUnfilteredNodes: number;
  readonly totalUnfilteredEdges: number;
}

export interface XrefGraphFilter {
  readonly provenance: ProvenanceFilter;
  readonly focusNodeId: string | null;
  readonly hopScope: HopScope;
}

export interface DiffLine {
  readonly kind: "context" | "add" | "del";
  readonly text: string;
}

export interface CommitArtifactStats {
  readonly marks: number;
  readonly xrefs: number;
  readonly notes: number;
  readonly reads: number;
  readonly chains: number;
  readonly lines: number;
}

export interface HistoryCommitNode {
  readonly commitId: string;
  readonly rawId: string;
  readonly index: number;
  readonly message: string;
  readonly timestampSec: number | null;
  readonly isWorking: boolean;
  readonly isHead: boolean;
  readonly source: string;
  readonly layers: readonly SavedOverlayLayer[];
  readonly stats: CommitArtifactStats;
  readonly delta: {
    readonly addedLines: number;
    readonly removedLines: number;
    readonly changedRefs: readonly string[];
    readonly marksDelta: number;
    readonly xrefsDelta: number;
    readonly notesDelta: number;
    readonly readsDelta: number;
    readonly chainsDelta: number;
  };
  readonly diff: readonly DiffLine[];
}

export interface HistoryGraph {
  readonly commits: readonly HistoryCommitNode[];
  readonly commitById: ReadonlyMap<string, HistoryCommitNode>;
  readonly hasWorkingChanges: boolean;
  readonly savedCommitCount: number;
}

/** Deterministic Mermaid-safe identifier from any canonical Bible ref. */
export function refToNodeId(ref: string): string {
  return "N_" + ref.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function escapeMermaidQuoted(text: string): string {
  return text.replace(/\\/g, "/").replace(/"/g, "'").replace(/[\r\n]+/g, " ").replace(/[<>]/g, "").trim();
}

function compareRefsCanonical(a: string, b: string): number {
  const pa = parseRef(a);
  const pb = parseRef(b);
  const ba = pa ? (BOOK_BY_CODE.get(pa.book)?.order ?? 999) : 999;
  const bb = pb ? (BOOK_BY_CODE.get(pb.book)?.order ?? 999) : 999;
  if (ba !== bb) return ba - bb;
  if ((pa?.chapter ?? 0) !== (pb?.chapter ?? 0)) return (pa?.chapter ?? 0) - (pb?.chapter ?? 0);
  if ((pa?.verseStart ?? 0) !== (pb?.verseStart ?? 0)) return (pa?.verseStart ?? 0) - (pb?.verseStart ?? 0);
  return a.localeCompare(b);
}

export function classifyBlame(blame: Blame): NodeProvenance {
  if (blame.actorKind === "ai") return blame.status === "verified" ? "verified" : "ai";
  if (blame.actorKind === "source") return "source";
  return "human";
}

function mergeProvenance(blames: readonly Blame[]): NodeProvenance {
  let hasAi = false;
  let hasVerified = false;
  let hasHuman = false;
  let hasSource = false;
  for (const b of blames) {
    const p = classifyBlame(b);
    if (p === "ai") hasAi = true;
    else if (p === "verified") hasVerified = true;
    else if (p === "human") hasHuman = true;
    else hasSource = true;
  }
  if (hasAi && !hasHuman && !hasVerified) return "ai";
  if (hasHuman) return "human";
  if (hasVerified) return "verified";
  if (hasAi) return "ai";
  return hasSource ? "source" : "human";
}

function pushMap<T>(map: Map<string, T[]>, key: string, item: T): void {
  const list = map.get(key);
  if (list) list.push(item);
  else map.set(key, [item]);
}

export function lookupPassageVerses(
  ref: string,
  translation: Translation = "BSB",
  maxVerses = 4,
): readonly { readonly ref: string; readonly label: string; readonly text: string }[] {
  const out: { ref: string; label: string; text: string }[] = [];
  for (const vRef of expandRefToVerses(ref)) {
    const entry = VERSE_BY_REF.get(vRef);
    if (!entry) continue;
    out.push({
      ref: entry.ref,
      label: `${entry.chapter}:${entry.verse}`,
      text: entry.text[translation] ?? entry.text.BSB,
    });
    if (out.length >= maxVerses) break;
  }
  return out;
}

export function buildXrefGraph(
  doc: ParsedDocument,
  filter: XrefGraphFilter = { provenance: "all", focusNodeId: null, hopScope: "all" },
): XrefGraph {
  const allEdges: XrefGraphEdge[] = [];
  const marksByRef = new Map<string, MarkArtifact[]>();
  const notesByRef = new Map<string, NoteArtifact[]>();
  const readsByRef = new Map<string, ReadArtifact[]>();
  const chainsByRef = new Map<string, ChainDef[]>();
  const blamesByRef = new Map<string, Blame[]>();

  for (const art of doc.artifacts) {
    if (art.kind === "mark") {
      pushMap(marksByRef, art.ref, art);
      pushMap(blamesByRef, art.ref, art.blame);
    } else if (art.kind === "note") {
      pushMap(notesByRef, art.ref, art);
      pushMap(blamesByRef, art.ref, art.blame);
      art.inlineRefs.forEach((target, i) => {
        if (!target || target === art.ref) return;
        allEdges.push({
          id: `inline:${art.line}:${i}:${art.ref}->${target}`,
          kind: "inline",
          fromRef: art.ref,
          toRef: target,
          fromNodeId: refToNodeId(art.ref),
          toNodeId: refToNodeId(target),
          bidirectional: false,
          rel: "see",
          blame: art.blame,
          line: art.line,
        });
        pushMap(blamesByRef, target, art.blame);
      });
    } else if (art.kind === "read") {
      pushMap(readsByRef, art.ref, art);
      pushMap(blamesByRef, art.ref, art.blame);
    } else if (art.kind === "xref") {
      // `parseDocument` already compiles `chain` hops into `artifacts` with `id: "chain:..."`
      if (art.id.startsWith("chain:")) continue;
      allEdges.push({
        id: `xref:${art.id}`,
        kind: "xref",
        fromRef: art.from,
        toRef: art.to,
        fromNodeId: refToNodeId(art.from),
        toNodeId: refToNodeId(art.to),
        bidirectional: art.bidirectional,
        rel: art.rel,
        blame: art.blame,
        line: art.line,
      });
      pushMap(blamesByRef, art.from, art.blame);
      pushMap(blamesByRef, art.to, art.blame);
    }
  }

  for (const ch of doc.chains) {
    for (const r of ch.refs) {
      pushMap(chainsByRef, r, ch);
      pushMap(blamesByRef, r, ch.blame);
    }
    for (let i = 0; i < ch.refs.length - 1; i++) {
      allEdges.push({
        id: `chain:${ch.line}:${i}:${ch.refs[i]}->${ch.refs[i + 1]}`,
        kind: "chain",
        fromRef: ch.refs[i],
        toRef: ch.refs[i + 1],
        fromNodeId: refToNodeId(ch.refs[i]),
        toNodeId: refToNodeId(ch.refs[i + 1]),
        bidirectional: false,
        rel: ch.rel,
        blame: ch.blame,
        chainName: ch.name,
        line: ch.line,
      });
    }
  }

  const unfilteredRefs = new Set<string>();
  for (const e of allEdges) {
    unfilteredRefs.add(e.fromRef);
    unfilteredRefs.add(e.toRef);
  }

  let filteredEdges = allEdges.filter((e) => {
    if (filter.provenance === "all") return true;
    const p = classifyBlame(e.blame);
    if (filter.provenance === "trusted") return p === "human" || p === "verified";
    return p === filter.provenance;
  });

  if (filter.focusNodeId && filter.hopScope !== "all") {
    const maxHops = filter.hopScope === "1" ? 1 : 2;
    const adj = new Map<string, Set<string>>();
    for (const e of filteredEdges) {
      if (!adj.has(e.fromNodeId)) adj.set(e.fromNodeId, new Set());
      if (!adj.has(e.toNodeId)) adj.set(e.toNodeId, new Set());
      adj.get(e.fromNodeId)!.add(e.toNodeId);
      adj.get(e.toNodeId)!.add(e.fromNodeId);
    }
    if (adj.has(filter.focusNodeId)) {
      const visited = new Set<string>([filter.focusNodeId]);
      let frontier = [filter.focusNodeId];
      for (let hop = 0; hop < maxHops; hop++) {
        const next: string[] = [];
        for (const id of frontier) {
          for (const nb of adj.get(id) ?? []) {
            if (!visited.has(nb)) {
              visited.add(nb);
              next.push(nb);
            }
          }
        }
        frontier = next;
      }
      filteredEdges = filteredEdges.filter((e) => visited.has(e.fromNodeId) && visited.has(e.toNodeId));
    }
  }

  const activeRefs = new Set<string>();
  for (const e of filteredEdges) {
    activeRefs.add(e.fromRef);
    activeRefs.add(e.toRef);
  }

  const nodes: XrefGraphNode[] = [];
  const nodeById = new Map<string, XrefGraphNode>();
  const nodeByRef = new Map<string, XrefGraphNode>();

  for (const ref of [...activeRefs].sort(compareRefsCanonical)) {
    const parsed = parseRef(ref);
    const bookCode = parsed?.book ?? ref.split(".")[0] ?? "UNK";
    const bookMeta = BOOK_BY_CODE.get(bookCode);
    const nodeId = refToNodeId(ref);
    const outgoing = filteredEdges.filter((e) => e.fromRef === ref || (e.bidirectional && e.toRef === ref));
    const incoming = filteredEdges.filter((e) => e.toRef === ref || (e.bidirectional && e.fromRef === ref));
    const edgeBlames = filteredEdges.filter((e) => e.fromRef === ref || e.toRef === ref).map((e) => e.blame);

    const node: XrefGraphNode = {
      nodeId,
      ref,
      label: humanRefLabel(ref),
      book: bookCode,
      bookName: bookMeta?.name ?? bookCode,
      testament: bookMeta?.testament ?? "NT",
      chapterRef: `${bookCode}.${parsed?.chapter ?? 1}`,
      provenance: mergeProvenance([...(blamesByRef.get(ref) ?? []), ...edgeBlames]),
      marks: marksByRef.get(ref) ?? [],
      notes: notesByRef.get(ref) ?? [],
      reads: readsByRef.get(ref) ?? [],
      chains: chainsByRef.get(ref) ?? [],
      outgoing,
      incoming,
    };
    nodes.push(node);
    nodeById.set(nodeId, node);
    nodeByRef.set(ref, node);
  }

  return {
    nodes,
    nodeById,
    nodeByRef,
    edges: filteredEdges,
    totalUnfilteredNodes: unfilteredRefs.size,
    totalUnfilteredEdges: allEdges.length,
  };
}

/** Picks the richest initial hub node (preferring loaded Scripture + marks/notes + degree). */
export function pickDefaultXrefNodeId(graph: XrefGraph, translation: Translation = "BSB"): string | null {
  let best: XrefGraphNode | null = null;
  let bestScore = -1;
  for (const n of graph.nodes) {
    const hasVerse = lookupPassageVerses(n.ref, translation, 1).length > 0 ? 5 : 0;
    const score = hasVerse + n.marks.length * 4 + n.notes.length * 4 + n.outgoing.length + n.incoming.length;
    if (score > bestScore) {
      bestScore = score;
      best = n;
    }
  }
  return best?.nodeId ?? null;
}

export function emitXrefMermaid(
  graph: XrefGraph,
  options: {
    readonly direction?: GraphDirection;
    readonly groupByBook?: boolean;
    readonly selectedNodeId?: string | null;
  } = {},
): string {
  const dir = options.direction ?? "LR";
  const groupByBook = options.groupByBook ?? true;
  const selectedId = options.selectedNodeId ?? null;
  const lines: string[] = [`flowchart ${dir}`];

  if (graph.nodes.length === 0) {
    lines.push(`  EMPTY["No cross-references match the active filter"]`);
    return lines.join("\n");
  }

  const nodeDecl = (n: XrefGraphNode): string => {
    const counts: string[] = [];
    if (n.notes.length > 0) counts.push(`${n.notes.length}n`);
    if (n.marks.length > 0) counts.push(`${n.marks.length}m`);
    const meta = counts.length > 0 ? ` · ${counts.join(" ")}` : "";
    return `${n.nodeId}["${escapeMermaidQuoted(`${n.label}${meta}`)}"]`;
  };

  if (groupByBook) {
    const byBook = new Map<string, XrefGraphNode[]>();
    for (const n of graph.nodes) pushMap(byBook, n.book, n);
    for (const [bookCode, bookNodes] of byBook.entries()) {
      lines.push(`  subgraph BK_${bookCode}["${escapeMermaidQuoted(`${bookNodes[0].bookName} (${bookNodes[0].testament})`)}"]`);
      for (const n of bookNodes) lines.push(`    ${nodeDecl(n)}`);
      lines.push("  end");
    }
  } else {
    for (const n of graph.nodes) lines.push(`  ${nodeDecl(n)}`);
  }

  const seenEdges = new Set<string>();
  for (const e of graph.edges) {
    const prov = classifyBlame(e.blame);
    const key = `${e.fromNodeId}|${e.toNodeId}|${e.kind}|${e.rel}|${prov}|${e.bidirectional}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);

    const lblParts = [e.kind === "chain" ? (e.rel === "see" ? "chain" : e.rel) : e.kind === "inline" ? "note link" : e.rel];
    if (prov === "ai") lblParts.push("AI");
    else if (prov === "source") lblParts.push(e.blame.actorId);

    const arrow =
      e.kind === "chain"
        ? "==>"
        : prov === "ai"
          ? e.bidirectional
            ? "<-.->"
            : "-.->"
          : e.bidirectional
            ? "<-->"
            : "-->";

    lines.push(`  ${e.fromNodeId} ${arrow}|"${escapeMermaidQuoted(lblParts.join(" · "))}"| ${e.toNodeId}`);
  }

  for (const n of graph.nodes) {
    const cls = selectedId === n.nodeId ? `node-${n.provenance},is-selected` : `node-${n.provenance}`;
    lines.push(`  class ${n.nodeId} ${cls}`);
  }

  return lines.join("\n");
}

/** Emits open-standard JSON Canvas v1.0 (https://jsoncanvas.org/spec/1.0/). */
export function emitXrefJsonCanvas(graph: XrefGraph, translation: Translation = "BSB"): string {
  const colW = 340;
  const colGap = 110;
  const cardH = 180;
  const rowGap = 64;
  const byBook = new Map<string, XrefGraphNode[]>();
  for (const n of graph.nodes) pushMap(byBook, n.book, n);

  const colorFor = (p: NodeProvenance) => (p === "human" ? "1" : p === "verified" ? "4" : p === "ai" ? "6" : "5");
  const canvasNodes: Record<string, unknown>[] = [];
  let col = 0;

  for (const [bookCode, bookNodes] of byBook.entries()) {
    const x = col * (colW + colGap);
    canvasNodes.push({
      id: `grp_${bookCode}`,
      type: "group",
      x: x - 24,
      y: -48,
      width: colW + 48,
      height: Math.max(240, bookNodes.length * (cardH + rowGap) + 40) + 48,
      label: `${bookNodes[0].bookName} (${bookNodes[0].testament})`,
    });

    bookNodes.forEach((n, row) => {
      const verses = lookupPassageVerses(n.ref, translation, 1);
      const md: string[] = [`### ${n.label} (\`${n.ref}\`)`];
      if (verses.length > 0) {
        const t = verses[0].text;
        md.push(`> ${t.length > 140 ? t.slice(0, 137) + "..." : t}`);
      }
      if (n.notes.length > 0) md.push(`- ${(n.notes[0].text.split("\n")[0] ?? "").slice(0, 120)}`);
      const tags = [...new Set(n.marks.flatMap((m) => m.tags))].slice(0, 4).join(" ");
      if (tags) md.push(tags);
      md.push(`*provenance: ${n.provenance}*`);

      canvasNodes.push({
        id: n.nodeId,
        type: "text",
        x,
        y: row * (cardH + rowGap),
        width: colW,
        height: cardH,
        color: colorFor(n.provenance),
        text: md.join("\n\n"),
      });
    });
    col++;
  }

  const canvasEdges = graph.edges.map((e, idx) => ({
    id: `edge_${idx}_${e.fromNodeId}_${e.toNodeId}`,
    fromNode: e.fromNodeId,
    toNode: e.toNodeId,
    fromEnd: e.bidirectional ? "arrow" : "none",
    toEnd: "arrow",
    color: colorFor(classifyBlame(e.blame)),
    label: e.chainName ? `${e.rel} · ${e.chainName}` : `${e.rel} (${e.blame.by})`,
  }));

  return JSON.stringify({ nodes: canvasNodes, edges: canvasEdges }, null, 2);
}

/** Deterministic line-level LCS diff between two `.leaf` snapshots. */
export function computeLineDiff(before: string, after: string): readonly DiffLine[] {
  const a = before ? before.replace(/\r\n/g, "\n").split("\n") : [];
  const b = after ? after.replace(/\r\n/g, "\n").split("\n") : [];

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  const out: DiffLine[] = [];
  for (let i = 0; i < prefix; i++) out.push({ kind: "context", text: a[i] });

  if (aMid.length * bMid.length > 250_000) {
    for (const line of aMid) out.push({ kind: "del", text: line });
    for (const line of bMid) out.push({ kind: "add", text: line });
  } else {
    const m = aMid.length;
    const n = bMid.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = aMid[i] === bMid[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        out.push({ kind: "context", text: aMid[i++] });
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ kind: "del", text: aMid[i++] });
      } else {
        out.push({ kind: "add", text: bMid[j++] });
      }
    }
    while (i < m) out.push({ kind: "del", text: aMid[i++] });
    while (j < n) out.push({ kind: "add", text: bMid[j++] });
  }

  for (let i = a.length - suffix; i < a.length; i++) out.push({ kind: "context", text: a[i] });
  return out;
}

function summarizeDocStats(source: string): CommitArtifactStats {
  const doc = parseDocument(source);
  let marks = 0;
  let xrefs = 0;
  let notes = 0;
  let reads = 0;
  for (const a of doc.artifacts) {
    if (a.kind === "mark") marks++;
    else if (a.kind === "xref") xrefs++;
    else if (a.kind === "note") notes++;
    else if (a.kind === "read") reads++;
  }
  return {
    marks,
    xrefs,
    notes,
    reads,
    chains: doc.chains.length,
    lines: source.split(/\r?\n/).filter((l) => l.trim().length > 0).length,
  };
}

function extractChangedRefs(diff: readonly DiffLine[]): readonly string[] {
  const refs = new Set<string>();
  let blockRef: string | null = null;
  for (const line of diff) {
    const trimmed = line.text.trim();
    if (trimmed.startsWith("@")) {
      const m = /^@([^\s#]+)/.exec(trimmed);
      if (m) blockRef = parseRef(m[1])?.canonical ?? m[1];
    } else if (/^(chain|rule)\s/.test(trimmed)) {
      blockRef = null;
    }
    if (line.kind !== "context" && blockRef) refs.add(blockRef);
  }
  return [...refs].sort(compareRefsCanonical);
}

function layersKey(layers: readonly SavedOverlayLayer[]): string {
  return layers.map((l) => `${l.name}:${l.enabled}:${l.source}`).join("\0");
}

/**
 * Builds the version history graph strictly from real saved commits + current working tree
 * (zero fabricated commits, 100% deterministic).
 */
export function buildHistoryGraph(
  commits: readonly SavedCommit[],
  currentSource: string,
  currentLayers: readonly SavedOverlayLayer[] = [],
): HistoryGraph {
  const list: {
    rawId: string;
    message: string;
    timestampSec: number | null;
    source: string;
    layers: readonly SavedOverlayLayer[];
    isWorking: boolean;
  }[] = commits.map((c) => ({
    rawId: c.id,
    message: c.message,
    timestampSec: c.timestampSec,
    source: c.source,
    layers: c.layers,
    isWorking: false,
  }));

  const last = commits[commits.length - 1];
  const hasWorkingChanges =
    !last ||
    last.source.trimEnd() !== currentSource.trimEnd() ||
    layersKey(last.layers) !== layersKey(currentLayers);

  if (hasWorkingChanges) {
    list.push({
      rawId: "working",
      message: commits.length === 0 ? "Current study file (uncommitted)" : "Uncommitted working changes",
      timestampSec: null,
      source: currentSource,
      layers: currentLayers,
      isWorking: true,
    });
  }

  const nodes: HistoryCommitNode[] = [];
  const commitById = new Map<string, HistoryCommitNode>();

  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    const prev = i > 0 ? list[i - 1] : null;
    const stats = summarizeDocStats(entry.source);
    const prevStats = prev
      ? nodes[i - 1].stats
      : { marks: 0, xrefs: 0, notes: 0, reads: 0, chains: 0, lines: 0 };
    const diff = computeLineDiff(prev ? prev.source : "", entry.source);

    let addedLines = 0;
    let removedLines = 0;
    for (const d of diff) {
      if (d.kind === "add") addedLines++;
      else if (d.kind === "del") removedLines++;
    }

    const commitId = entry.isWorking ? "working" : `c${i + 1}`;
    const node: HistoryCommitNode = {
      commitId,
      rawId: entry.rawId,
      index: i,
      message: entry.message,
      timestampSec: entry.timestampSec,
      isWorking: entry.isWorking,
      isHead: !entry.isWorking && i === commits.length - 1,
      source: entry.source,
      layers: entry.layers,
      stats,
      delta: {
        addedLines,
        removedLines,
        changedRefs: extractChangedRefs(diff),
        marksDelta: stats.marks - prevStats.marks,
        xrefsDelta: stats.xrefs - prevStats.xrefs,
        notesDelta: stats.notes - prevStats.notes,
        readsDelta: stats.reads - prevStats.reads,
        chainsDelta: stats.chains - prevStats.chains,
      },
      diff,
    };

    nodes.push(node);
    commitById.set(commitId, node);
  }

  return { commits: nodes, commitById, hasWorkingChanges, savedCommitCount: commits.length };
}

export function emitHistoryMermaid(
  history: HistoryGraph,
  options: { readonly direction?: GraphDirection; readonly selectedCommitId?: string | null } = {},
): string {
  const lines: string[] = [`gitGraph ${options.direction ?? "LR"}:`];

  for (const c of history.commits) {
    const parts: string[] = [`id: "${escapeMermaidQuoted(c.commitId)}"`];
    if (options.selectedCommitId === c.commitId) parts.push("type: HIGHLIGHT");
    else if (c.isWorking) parts.push("type: REVERSE");

    const shortMsg = c.message.length > 22 ? c.message.slice(0, 20).trimEnd() + "..." : c.message;
    if (c.isWorking) parts.push(`tag: "Working"`);
    else if (c.isHead) parts.push(`tag: "HEAD · ${escapeMermaidQuoted(shortMsg)}"`);
    else parts.push(`tag: "${escapeMermaidQuoted(shortMsg)}"`);

    lines.push(`  commit ${parts.join(" ")}`);
  }

  return lines.join("\n");
}
