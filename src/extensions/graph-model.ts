/**
 * Pure, zero-DOM graph projection & open-format exporters for Interleaf.
 *
 * Strictly an opt-in UI extension: reads parsed `.leaf` documents and local
 * `StudyCommit` snapshots without modifying `.leaf` syntax or `interleaf-core`.
 *
 * Outputs plain open formats:
 * - Mermaid (`flowchart` for xrefs/chains/links, `gitGraph` for version history)
 *   rendered via `pele` (pele.run) or copied directly to GitHub/Obsidian/pele.run.
 * - JSON Canvas v1.0 (`.canvas`, jsoncanvas.org) for Obsidian & OSS canvas tools.
 * - Graphviz DOT (`.dot`) for archival CLI/SVG diagramming.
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
import type { SavedCommit, SavedOverlayLayer } from "../storage";
import { VERSE_BY_REF } from "../demo-provider";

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
  readonly bookOrder: number;
  readonly chapter: number;
  readonly verseStart: number;
  readonly chapterRef: string;
  readonly provenance: NodeProvenance;
  readonly marks: readonly MarkArtifact[];
  readonly notes: readonly NoteArtifact[];
  readonly reads: readonly ReadArtifact[];
  readonly chains: readonly ChainDef[];
  readonly outgoing: readonly XrefGraphEdge[];
  readonly incoming: readonly XrefGraphEdge[];
  readonly degree: number;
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
  readonly edgeKind: EdgeKindFilter;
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
  readonly rules: number;
  readonly lines: number;
}

export interface HistoryCommitNode {
  readonly commitId: string;
  readonly rawId: string;
  readonly index: number;
  readonly message: string;
  readonly timestampSec: number;
  readonly isWorking: boolean;
  readonly isHead: boolean;
  readonly isPreviewSample: boolean;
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
  readonly isPreviewSample: boolean;
}

/** Deterministic Mermaid-safe identifier from any canonical Bible ref (e.g. ROM.8.1-2 -> N_ROM_8_1_2). */
export function refToNodeId(ref: string): string {
  return "N_" + ref.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

function escapeMermaidQuoted(text: string): string {
  return text
    .replace(/\\/g, "/")
    .replace(/"/g, "'")
    .replace(/[\r\n]+/g, " ")
    .replace(/[<>]/g, "")
    .trim();
}

function shortRefDisplay(ref: string): string {
  return humanRefLabel(ref);
}

function compareRefsCanonical(a: string, b: string): number {
  const pa = parseRef(a);
  const pb = parseRef(b);
  const ba = pa ? BOOK_BY_CODE.get(pa.book)?.order ?? 999 : 999;
  const bb = pb ? BOOK_BY_CODE.get(pb.book)?.order ?? 999 : 999;
  if (ba !== bb) return ba - bb;
  const ca = pa?.chapter ?? 0;
  const cb = pb?.chapter ?? 0;
  if (ca !== cb) return ca - cb;
  const va = pa?.verseStart ?? 0;
  const vb = pb?.verseStart ?? 0;
  if (va !== vb) return va - vb;
  return a.localeCompare(b);
}

export function classifyBlame(blame: Blame): NodeProvenance {
  if (blame.actorKind === "ai") {
    return blame.status === "verified" ? "verified" : "ai";
  }
  if (blame.actorKind === "source") return "source";
  return "human";
}

function mergeProvenance(blames: readonly Blame[]): NodeProvenance {
  let hasAiProposed = false;
  let hasVerified = false;
  let hasHuman = false;
  let hasSource = false;
  for (const b of blames) {
    const p = classifyBlame(b);
    if (p === "ai") hasAiProposed = true;
    else if (p === "verified") hasVerified = true;
    else if (p === "human") hasHuman = true;
    else hasSource = true;
  }
  // Never hide unverified AI provenance behind human/source styling
  if (hasAiProposed && !hasHuman && !hasVerified) return "ai";
  if (hasHuman) return "human";
  if (hasVerified) return "verified";
  if (hasAiProposed) return "ai";
  if (hasSource) return "source";
  return "human";
}

function edgeMatchesFilter(edge: XrefGraphEdge, filter: XrefGraphFilter): boolean {
  if (filter.edgeKind !== "all" && edge.kind !== filter.edgeKind) return false;
  if (filter.provenance === "all") return true;
  const p = classifyBlame(edge.blame);
  if (filter.provenance === "trusted") return p === "human" || p === "verified";
  if (filter.provenance === "ai") return p === "ai";
  if (filter.provenance === "source") return p === "source";
  return true;
}

/** Collect verse text preview for a ref (up to 3 verses) from loaded demo corpus. */
export function lookupPassageVerses(
  ref: string,
  translation: Translation = "BSB",
  maxVerses: number = 4,
): readonly { readonly ref: string; readonly label: string; readonly text: string }[] {
  const expanded = expandRefToVerses(ref);
  const out: { ref: string; label: string; text: string }[] = [];
  for (const vRef of expanded) {
    const entry = VERSE_BY_REF.get(vRef);
    if (entry) {
      out.push({
        ref: entry.ref,
        label: `${entry.chapter}:${entry.verse}`,
        text: entry.text[translation] ?? entry.text.BSB,
      });
      if (out.length >= maxVerses) break;
    }
  }
  return out;
}

/**
 * Builds the Xref / Chain / Inline-link graph from a parsed `.leaf` document.
 */
export function buildXrefGraph(
  doc: ParsedDocument,
  filter: XrefGraphFilter = {
    provenance: "all",
    edgeKind: "all",
    focusNodeId: null,
    hopScope: "all",
  },
): XrefGraph {
  const allEdges: XrefGraphEdge[] = [];
  const marksByRef = new Map<string, MarkArtifact[]>();
  const notesByRef = new Map<string, NoteArtifact[]>();
  const readsByRef = new Map<string, ReadArtifact[]>();
  const chainsByRef = new Map<string, ChainDef[]>();
  const blamesByRef = new Map<string, Blame[]>();

  const pushBlame = (ref: string, blame: Blame) => {
    const list = blamesByRef.get(ref);
    if (list) list.push(blame);
    else blamesByRef.set(ref, [blame]);
  };

  for (const art of doc.artifacts) {
    if (art.kind === "mark") {
      const list = marksByRef.get(art.ref);
      if (list) list.push(art);
      else marksByRef.set(art.ref, [art]);
      pushBlame(art.ref, art.blame);
    } else if (art.kind === "note") {
      const list = notesByRef.get(art.ref);
      if (list) list.push(art);
      else notesByRef.set(art.ref, [art]);
      pushBlame(art.ref, art.blame);
      for (let i = 0; i < art.inlineRefs.length; i++) {
        const target = art.inlineRefs[i];
        if (!target || target === art.ref) continue;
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
        pushBlame(target, art.blame);
      }
    } else if (art.kind === "read") {
      const list = readsByRef.get(art.ref);
      if (list) list.push(art);
      else readsByRef.set(art.ref, [art]);
      pushBlame(art.ref, art.blame);
    } else if (art.kind === "xref") {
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
      pushBlame(art.from, art.blame);
      pushBlame(art.to, art.blame);
    }
  }

  for (const ch of doc.chains) {
    for (const r of ch.refs) {
      const list = chainsByRef.get(r);
      if (list) list.push(ch);
      else chainsByRef.set(r, [ch]);
      pushBlame(r, ch.blame);
    }
    for (let i = 0; i < ch.refs.length - 1; i++) {
      const fromRef = ch.refs[i];
      const toRef = ch.refs[i + 1];
      allEdges.push({
        id: `chain:${ch.line}:${i}:${fromRef}->${toRef}`,
        kind: "chain",
        fromRef,
        toRef,
        fromNodeId: refToNodeId(fromRef),
        toNodeId: refToNodeId(toRef),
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

  // Apply provenance + edge kind filters
  let filteredEdges = allEdges.filter((e) => edgeMatchesFilter(e, filter));

  // Collect active node IDs from filtered edges
  let activeRefs = new Set<string>();
  for (const e of filteredEdges) {
    activeRefs.add(e.fromRef);
    activeRefs.add(e.toRef);
  }

  // Apply optional 1-hop or 2-hop neighborhood focus scope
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
      let frontier: string[] = [filter.focusNodeId];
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
      filteredEdges = filteredEdges.filter(
        (e) => visited.has(e.fromNodeId) && visited.has(e.toNodeId),
      );
      activeRefs = new Set<string>();
      for (const e of filteredEdges) {
        activeRefs.add(e.fromRef);
        activeRefs.add(e.toRef);
      }
    }
  }

  const sortedRefs = [...activeRefs].sort(compareRefsCanonical);
  const nodes: XrefGraphNode[] = [];
  const nodeById = new Map<string, XrefGraphNode>();
  const nodeByRef = new Map<string, XrefGraphNode>();

  for (const ref of sortedRefs) {
    const parsed = parseRef(ref);
    const bookCode = parsed?.book ?? ref.split(".")[0] ?? "UNK";
    const bookMeta = BOOK_BY_CODE.get(bookCode);
    const nodeId = refToNodeId(ref);
    const outgoing = filteredEdges.filter(
      (e) => e.fromRef === ref || (e.bidirectional && e.toRef === ref),
    );
    const incoming = filteredEdges.filter(
      (e) => e.toRef === ref || (e.bidirectional && e.fromRef === ref),
    );
    const edgeBlames = filteredEdges
      .filter((e) => e.fromRef === ref || e.toRef === ref)
      .map((e) => e.blame);
    const allBlames = [...(blamesByRef.get(ref) ?? []), ...edgeBlames];
    const chapter = parsed?.chapter ?? 1;

    const node: XrefGraphNode = {
      nodeId,
      ref,
      label: shortRefDisplay(ref),
      book: bookCode,
      bookName: bookMeta?.name ?? bookCode,
      testament: bookMeta?.testament ?? "NT",
      bookOrder: bookMeta?.order ?? 999,
      chapter,
      verseStart: parsed?.verseStart ?? 1,
      chapterRef: `${bookCode}.${chapter}`,
      provenance: mergeProvenance(allBlames),
      marks: marksByRef.get(ref) ?? [],
      notes: notesByRef.get(ref) ?? [],
      reads: readsByRef.get(ref) ?? [],
      chains: chainsByRef.get(ref) ?? [],
      outgoing,
      incoming,
      degree: outgoing.length + incoming.length,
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

/**
 * Emits clean, theme-agnostic Mermaid `flowchart` syntax for an `XrefGraph`.
 * Uses semantic CSS classes (`node-human`, `node-verified`, `node-ai`, `node-source`,
 * `is-selected`) so `pele` inherits Interleaf's Paper/Ink theme via CSS variables.
 */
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
    const suffixParts: string[] = [];
    if (n.notes.length > 0) suffixParts.push(`${n.notes.length}n`);
    if (n.marks.length > 0) suffixParts.push(`${n.marks.length}m`);
    const meta = suffixParts.length > 0 ? ` · ${suffixParts.join(" ")}` : "";
    const text = escapeMermaidQuoted(`${n.label}${meta}`);
    return `${n.nodeId}["${text}"]`;
  };

  if (groupByBook) {
    const byBook = new Map<string, XrefGraphNode[]>();
    for (const n of graph.nodes) {
      const list = byBook.get(n.book);
      if (list) list.push(n);
      else byBook.set(n.book, [n]);
    }
    for (const [bookCode, bookNodes] of byBook.entries()) {
      const bookTitle = escapeMermaidQuoted(
        `${bookNodes[0].bookName} (${bookNodes[0].testament})`,
      );
      lines.push(`  subgraph BK_${bookCode}["${bookTitle}"]`);
      for (const n of bookNodes) {
        lines.push(`    ${nodeDecl(n)}`);
      }
      lines.push("  end");
    }
  } else {
    for (const n of graph.nodes) {
      lines.push(`  ${nodeDecl(n)}`);
    }
  }

  // Deduplicate identical edge tuples for visual calm while keeping all semantics in inspector
  const seenEdges = new Set<string>();
  for (const e of graph.edges) {
    const prov = classifyBlame(e.blame);
    const dedupKey = `${e.fromNodeId}|${e.toNodeId}|${e.kind}|${e.rel}|${prov}|${e.bidirectional}`;
    if (seenEdges.has(dedupKey)) continue;
    seenEdges.add(dedupKey);

    const labelParts: string[] = [];
    if (e.kind === "chain") {
      labelParts.push(e.rel === "see" ? "chain" : e.rel);
    } else if (e.kind === "inline") {
      labelParts.push("note link");
    } else {
      labelParts.push(e.rel);
    }
    if (prov === "ai") labelParts.push("AI");
    else if (prov === "source") labelParts.push(e.blame.actorId);
    const lbl = escapeMermaidQuoted(labelParts.join(" · "));

    let arrow = "-->";
    if (e.kind === "chain") {
      arrow = "==>";
    } else if (prov === "ai") {
      arrow = e.bidirectional ? "<-.->" : "-.->";
    } else if (e.bidirectional) {
      arrow = "<-->";
    }
    lines.push(`  ${e.fromNodeId} ${arrow}|"${lbl}"| ${e.toNodeId}`);
  }

  for (const n of graph.nodes) {
    const classes = [`node-${n.provenance}`];
    if (selectedId && n.nodeId === selectedId) classes.push("is-selected");
    lines.push(`  class ${n.nodeId} ${classes.join(",")}`);
  }

  return lines.join("\n");
}

/**
 * Emits open-standard JSON Canvas v1.0 (https://jsoncanvas.org/spec/1.0/)
 * for one-way export to Obsidian or any OSS JSON Canvas viewer.
 */
export function emitXrefJsonCanvas(
  graph: XrefGraph,
  translation: Translation = "BSB",
): string {
  const colWidth = 340;
  const colGap = 110;
  const cardHeight = 180;
  const rowGap = 64;

  const byBook = new Map<string, XrefGraphNode[]>();
  for (const n of graph.nodes) {
    const list = byBook.get(n.book);
    if (list) list.push(n);
    else byBook.set(n.book, [n]);
  }

  const colorFor = (prov: NodeProvenance): string => {
    if (prov === "human") return "1"; // red / vermilion
    if (prov === "verified") return "4"; // green
    if (prov === "ai") return "6"; // purple / violet
    return "5"; // cyan / muted source
  };

  const canvasNodes: Record<string, unknown>[] = [];
  let colIdx = 0;

  for (const [bookCode, bookNodes] of byBook.entries()) {
    const groupX = colIdx * (colWidth + colGap);
    const groupHeight = Math.max(240, bookNodes.length * (cardHeight + rowGap) + 40);

    canvasNodes.push({
      id: `grp_${bookCode}`,
      type: "group",
      x: groupX - 24,
      y: -48,
      width: colWidth + 48,
      height: groupHeight + 48,
      label: `${bookNodes[0].bookName} (${bookNodes[0].testament})`,
    });

    bookNodes.forEach((n, rowIdx) => {
      const verses = lookupPassageVerses(n.ref, translation, 1);
      const mdLines: string[] = [`### ${n.label} (\`${n.ref}\`)`];
      if (verses.length > 0) {
        const snippet =
          verses[0].text.length > 140 ? verses[0].text.slice(0, 137) + "..." : verses[0].text;
        mdLines.push(`> ${snippet}`);
      }
      if (n.notes.length > 0) {
        const firstNote = n.notes[0].text.split("\n")[0] ?? "";
        mdLines.push(`- ${firstNote.slice(0, 120)}`);
      }
      if (n.marks.length > 0) {
        const tags = [...new Set(n.marks.flatMap((m) => m.tags))].slice(0, 4).join(" ");
        if (tags) mdLines.push(tags);
      }
      mdLines.push(`*provenance: ${n.provenance}*`);

      canvasNodes.push({
        id: n.nodeId,
        type: "text",
        x: groupX,
        y: rowIdx * (cardHeight + rowGap),
        width: colWidth,
        height: cardHeight,
        color: colorFor(n.provenance),
        text: mdLines.join("\n\n"),
      });
    });

    colIdx++;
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

/**
 * Emits standard Graphviz DOT (`.dot`) for long-lived archival / CLI rendering.
 */
export function emitXrefDot(graph: XrefGraph): string {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const lines: string[] = [
    "digraph InterleafXrefs {",
    '  rankdir="LR";',
    '  graph [fontname="Plus Jakarta Sans", pad="0.4", nodesep="0.4", ranksep="0.7"];',
    '  node [shape="box", style="rounded", fontname="Plus Jakarta Sans", fontsize="11"];',
    '  edge [fontname="IBM Plex Mono", fontsize="9"];',
  ];

  const byBook = new Map<string, XrefGraphNode[]>();
  for (const n of graph.nodes) {
    const list = byBook.get(n.book);
    if (list) list.push(n);
    else byBook.set(n.book, [n]);
  }

  for (const [bookCode, bookNodes] of byBook.entries()) {
    lines.push(`  subgraph cluster_${bookCode} {`);
    lines.push(`    label="${esc(bookNodes[0].bookName)} (${bookNodes[0].testament})";`);
    for (const n of bookNodes) {
      lines.push(`    ${n.nodeId} [label="${esc(n.label)}"];`);
    }
    lines.push("  }");
  }

  for (const e of graph.edges) {
    const attrs: string[] = [`label="${esc(e.rel)}"`];
    if (e.bidirectional) attrs.push('dir="both"');
    if (classifyBlame(e.blame) === "ai") attrs.push('style="dashed"');
    if (e.kind === "chain") attrs.push('penwidth="2"');
    lines.push(`  ${e.fromNodeId} -> ${e.toNodeId} [${attrs.join(", ")}];`);
  }

  lines.push("}");
  return lines.join("\n");
}

/**
 * Simple, deterministic line-level LCS diff between two `.leaf` source snapshots.
 */
export function computeLineDiff(before: string, after: string): readonly DiffLine[] {
  const a = before ? before.replace(/\r\n/g, "\n").split("\n") : [];
  const b = after ? after.replace(/\r\n/g, "\n").split("\n") : [];

  // Guard pathological huge files gracefully with fast prefix/suffix trim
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
        if (aMid[i] === bMid[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) {
        out.push({ kind: "context", text: aMid[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push({ kind: "del", text: aMid[i] });
        i++;
      } else {
        out.push({ kind: "add", text: bMid[j] });
        j++;
      }
    }
    while (i < m) out.push({ kind: "del", text: aMid[i++] });
    while (j < n) out.push({ kind: "add", text: bMid[j++] });
  }

  for (let i = a.length - suffix; i < a.length; i++) {
    out.push({ kind: "context", text: a[i] });
  }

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
    rules: doc.rules.length,
    lines: source.split(/\r?\n/).filter((l) => l.trim().length > 0).length,
  };
}

function extractChangedRefs(diff: readonly DiffLine[]): readonly string[] {
  const refs = new Set<string>();
  let currentBlockRef: string | null = null;
  for (const line of diff) {
    const trimmed = line.text.trim();
    if (trimmed.startsWith("@")) {
      const m = /^@([^\s#]+)/.exec(trimmed);
      if (m) {
        const parsed = parseRef(m[1]);
        currentBlockRef = parsed?.canonical ?? m[1];
      }
    } else if (/^(chain|rule)\s/.test(trimmed)) {
      currentBlockRef = null;
    }
    if (line.kind !== "context" && currentBlockRef) {
      refs.add(currentBlockRef);
    }
  }
  return [...refs].sort(compareRefsCanonical);
}

/**
 * Generates a realistic 3-step preview commit progression from a `.leaf` source
 * when inspecting a built-in preset or an uncommitted fresh workspace.
 */
export function buildPreviewCommitsForSource(source: string): readonly SavedCommit[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const headerEnd = lines.findIndex((l) => l.trim().startsWith("@"));
  const blockIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith("@") || /^(chain|rule)\s/.test(lines[i].trim())) {
      blockIndices.push(i);
    }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (headerEnd < 0 || blockIndices.length < 3) {
    return [
      {
        id: "preview-1",
        message: "Initial study snapshot",
        timestampSec: nowSec - 3600,
        source,
        layers: [],
      },
    ];
  }

  const cut1 = blockIndices[Math.max(1, Math.floor(blockIndices.length * 0.35))];
  const cut2 = blockIndices[Math.max(2, Math.floor(blockIndices.length * 0.72))];

  const s1 = lines.slice(0, cut1).join("\n").trimEnd() + "\n";
  const s2 = lines.slice(0, cut2).join("\n").trimEnd() + "\n";
  const s3 = source.trimEnd() + "\n";

  return [
    {
      id: "preview-1",
      message: "Start passage notes & first marks",
      timestampSec: nowSec - 86400 * 6,
      source: s1,
      layers: [],
    },
    {
      id: "preview-2",
      message: "Add cross-references & review AI links",
      timestampSec: nowSec - 86400 * 2,
      source: s2,
      layers: [],
    },
    {
      id: "preview-3",
      message: "Complete chains & Strong's rules",
      timestampSec: nowSec - 1800,
      source: s3,
      layers: [],
    },
  ];
}

function layersKey(layers: readonly SavedOverlayLayer[]): string {
  return layers.map((l) => `${l.name}:${l.enabled}:${l.source}`).join("\0");
}

/**
 * Builds the version history graph model with structured per-commit diffs.
 */
export function buildHistoryGraph(
  commits: readonly SavedCommit[],
  currentSource: string,
  currentLayers: readonly SavedOverlayLayer[] = [],
  options: { readonly isPreviewSample?: boolean } = {},
): HistoryGraph {
  const isPreviewSample = options.isPreviewSample ?? false;
  const list: {
    rawId: string;
    message: string;
    timestampSec: number;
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
    !isPreviewSample &&
    (!last ||
      last.source.trimEnd() !== currentSource.trimEnd() ||
      layersKey(last.layers) !== layersKey(currentLayers));

  if (hasWorkingChanges) {
    list.push({
      rawId: "working",
      message: "Uncommitted working changes",
      timestampSec: Math.floor(Date.now() / 1000),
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
      : { marks: 0, xrefs: 0, notes: 0, reads: 0, chains: 0, rules: 0, lines: 0 };
    const diff = computeLineDiff(prev ? prev.source : "", entry.source);

    let addedLines = 0;
    let removedLines = 0;
    for (const d of diff) {
      if (d.kind === "add") addedLines++;
      else if (d.kind === "del") removedLines++;
    }

    const commitId = entry.isWorking ? "working" : `c${i + 1}`;
    const isHead = !entry.isWorking && i === commits.length - 1;

    const node: HistoryCommitNode = {
      commitId,
      rawId: entry.rawId,
      index: i,
      message: entry.message,
      timestampSec: entry.timestampSec,
      isWorking: entry.isWorking,
      isHead,
      isPreviewSample,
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

  return {
    commits: nodes,
    commitById,
    hasWorkingChanges,
    isPreviewSample,
  };
}

/**
 * Emits clean Mermaid `gitGraph` syntax for `pele/diagrams/gitGraph`.
 * Every commit uses its exact `commitId` (`c1`, `c2`, ..., `working`) so clicking
 * `<g class="pele-commit" data-id="...">` resolves directly to the commit inspector.
 */
export function emitHistoryMermaid(
  history: HistoryGraph,
  options: {
    readonly direction?: GraphDirection;
    readonly selectedCommitId?: string | null;
  } = {},
): string {
  const dir = options.direction ?? "LR";
  const selectedId = options.selectedCommitId ?? null;
  const lines: string[] = [`gitGraph ${dir}:`];

  for (const c of history.commits) {
    const parts: string[] = [`id: "${escapeMermaidQuoted(c.commitId)}"`];
    if (selectedId === c.commitId) {
      parts.push("type: HIGHLIGHT");
    } else if (c.isWorking) {
      parts.push("type: REVERSE");
    }

    const shortMsg =
      c.message.length > 22 ? c.message.slice(0, 20).trimEnd() + "..." : c.message;
    if (c.isWorking) {
      parts.push(`tag: "Working"`);
    } else if (c.isHead) {
      parts.push(`tag: "HEAD · ${escapeMermaidQuoted(shortMsg)}"`);
    } else {
      parts.push(`tag: "${escapeMermaidQuoted(shortMsg)}"`);
    }

    lines.push(`  commit ${parts.join(" ")}`);
  }

  if (history.commits.length === 0) {
    lines.push(`  commit id: "empty" tag: "No snapshots"`);
  }

  return lines.join("\n");
}
