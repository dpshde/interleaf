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

import { formatActorDisplay } from "../core/actor-display";
import {
  BOOK_BY_CODE,
  expandRefToVerses,
  humanRefLabel,
  parseRef,
  refInScope,
  type Testament,
  type Translation,
} from "../core/bible";
import { computeLineDiff, type DiffLine } from "../core/diff";
import { FULL_PACK_BOOK_CODE, groupLoadedSpaces, type LibraryCatalog, type LibraryPack } from "../core/leaf-library";
import { computeSemanticLeafDiff, hasSemanticLeafChanges } from "../core/workspace";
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

export { computeLineDiff, type DiffLine };
import { VERSE_BY_REF } from "../demo-provider";
import type { SavedCommit, SavedOverlayLayer } from "../storage";

export type NodeProvenance = "human" | "verified" | "ai" | "source";
export type XrefEdgeKind = "xref" | "chain" | "inline";
export type ProvenanceFilter = "all" | "trusted" | "ai" | "source";
export type EdgeKindFilter = "all" | XrefEdgeKind;
export type HopScope = "all" | "1" | "2";
export type GraphDirection = "LR" | "TB";

/** Default readable diagram budget so large imported library works stay crisp and legible in `pele`. */
export const DEFAULT_GRAPH_MAX_NODES = 36;
export const DEFAULT_GRAPH_MAX_EDGES = 60;
/** Hard safety ceiling well below `pele`'s 50,000-character parser limit. */
export const MAX_MERMAID_CHARS = 45_000;
/** Files above this threshold use Rust `LayerIndexStore` book/chapter slicing before parsing. */
export const LARGE_GRAPH_SOURCE_BYTES = 2_200_000;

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
  /** Unbudgeted connections within the active scope so Inspector can walk beyond viewport limits. */
  readonly allOutgoing: readonly XrefGraphEdge[];
  readonly allIncoming: readonly XrefGraphEdge[];
}

export interface GraphBookSummary {
  readonly code: string;
  readonly name: string;
  readonly count: number;
}

export interface GraphChapterSummary {
  readonly ref: string;
  readonly chapter: number;
  readonly count: number;
}

export interface GraphChainSummary {
  readonly name: string;
  readonly count: number;
}

export interface XrefGraph {
  readonly nodes: readonly XrefGraphNode[];
  readonly nodeById: ReadonlyMap<string, XrefGraphNode>;
  readonly nodeByRef: ReadonlyMap<string, XrefGraphNode>;
  readonly edges: readonly XrefGraphEdge[];
  readonly totalUnfilteredNodes: number;
  readonly totalUnfilteredEdges: number;
  readonly totalScopeNodes: number;
  readonly totalScopeEdges: number;
  readonly truncated: boolean;
  readonly budgetAnchorNodeId: string | null;
  readonly isAnnotatedFallback: boolean;
  readonly availableBooks: readonly GraphBookSummary[];
  readonly availableChapters: readonly GraphChapterSummary[];
  readonly availableChains: readonly GraphChainSummary[];
  readonly availableEdgeKinds: readonly XrefEdgeKind[];
  readonly allDocRefs: ReadonlySet<string>;
}

export interface XrefGraphFilter {
  readonly provenance: ProvenanceFilter;
  readonly focusNodeId: string | null;
  readonly hopScope: HopScope;
  readonly edgeKind?: EdgeKindFilter;
  readonly bookScope?: string | null;
  readonly chapterScope?: string | null;
  readonly chainName?: string | null;
  readonly query?: string | null;
  readonly includeIsolated?: boolean;
  readonly maxNodes?: number;
  readonly maxEdges?: number;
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

/** Formats a clean human-readable display label for an imported `.leaf` space filename. */
export function formatSpaceSourceLabel(filename: string, catalog: LibraryCatalog | null): string {
  const grouped = groupLoadedSpaces(
    [{ id: `tmp:${filename}`, name: filename, source: "", enabled: false }],
    catalog,
  );
  const work = grouped[0]?.works[0];
  const entry = work?.entries[0];
  if (work) {
    if (entry?.scopeLabel && entry.scopeLabel !== "Full work") {
      return `${work.title} · ${entry.scopeLabel}`;
    }
    return work.title;
  }
  const stem = filename.trim().replace(/\.leaf$/i, "");
  return (
    stem
      .split(/[-_\s]+/)
      .filter(Boolean)
      .map((w) => (w.length <= 4 && w === w.toUpperCase() && /[A-Z]/.test(w) ? w : w[0].toUpperCase() + w.slice(1)))
      .join(" ") || filename
  );
}

/** Formats a clean display name for a `source:` actor ID (e.g. `westminster-confession-of-faith`). */
export function formatSourceActorLabel(actorId: string, catalog: LibraryCatalog | null = null): string {
  const norm = actorId.trim().toLowerCase();
  if (catalog) {
    const byMatch = `source:${norm}`;
    const pack = catalog.packs.find(
      (p) => p.by.toLowerCase() === byMatch || p.id.replace(/_/g, "-").toLowerCase() === norm,
    );
    if (pack) return pack.shortTitle;
  }
  return norm
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => (w.length <= 3 && /^(tsk|kjv|bsb|ot|nt|wcf|wlc|gnt)$/i.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(" ");
}

export interface MatchedLibraryPack {
  readonly pack: LibraryPack;
  readonly bookCode: string | null;
  readonly isFull: boolean;
}

export interface GraphShareTarget {
  readonly kind: "preset" | "pack";
  readonly presetId?: string;
  readonly packId?: string;
  /** Optional R2 shard book code (e.g. `"ROM"`) or `"ALL"` for sharded packs. */
  readonly shard?: string | null;
}

export type GraphViewMode = "atlas" | "diagram";
export type AtlasGranularityParam = "books" | "chapters" | "passages";
export type AtlasLayoutParam = "constellation" | "ring";

export interface GraphShareParams {
  readonly target: GraphShareTarget;
  readonly tab?: "xrefs" | "history";
  readonly viewMode?: GraphViewMode;
  readonly granularity?: AtlasGranularityParam | null;
  readonly atlasLayout?: AtlasLayoutParam | null;
  readonly bookScope?: string | null;
  readonly chapterScope?: string | null;
  readonly chainName?: string | null;
  readonly ref?: string | null;
  readonly hopScope?: HopScope;
  readonly provenance?: ProvenanceFilter;
  readonly edgeKind?: EdgeKindFilter;
  readonly query?: string | null;
  readonly direction?: GraphDirection;
}

export interface ParsedGraphShareUrl {
  readonly kind: "preset" | "pack" | "layer" | "default";
  readonly presetId: string | null;
  readonly packId: string | null;
  readonly shard: string | null;
  readonly layerName: string | null;
  readonly tab: "xrefs" | "history";
  readonly viewMode: GraphViewMode | null;
  readonly granularity: AtlasGranularityParam | null;
  readonly atlasLayout: AtlasLayoutParam;
  readonly bookScope: string | null;
  readonly chapterScope: string | null;
  readonly preferredChapter: string | null;
  readonly chainName: string | null;
  readonly ref: string | null;
  readonly hopScope: HopScope;
  readonly provenance: ProvenanceFilter;
  readonly edgeKind: EdgeKindFilter;
  readonly query: string;
  readonly direction: GraphDirection;
}

/** Resolves an imported `.leaf` space filename back to its Open `.leaf` Library pack & shard (if any). */
export function resolveLibraryPackForLayer(
  filename: string,
  catalog: LibraryCatalog | null,
): MatchedLibraryPack | null {
  if (!catalog || !filename.trim()) return null;
  const stem = filename.trim().replace(/\.leaf$/i, "").toLowerCase();
  for (const pack of catalog.packs) {
    const idLower = pack.id.toLowerCase();
    const normId = idLower.replace(/_/g, "-");
    if (stem === normId || stem === idLower) {
      return { pack, bookCode: null, isFull: true };
    }
    for (const prefix of normId === idLower ? [`${normId}-`] : [`${normId}-`, `${idLower}-`]) {
      if (stem.startsWith(prefix)) {
        const tail = stem.slice(prefix.length).toUpperCase();
        if (pack.books?.[tail] || BOOK_BY_CODE.has(tail)) {
          return { pack, bookCode: tail, isFull: false };
        }
      }
    }
  }
  return null;
}

/** Builds a clean, canonical, zero-server shareable `/graph?...` URL for any preset or Open Library pack. */
export function buildGraphShareUrl(
  origin: string,
  params: GraphShareParams,
  catalog: LibraryCatalog | null = null,
): string {
  const qs = new URLSearchParams();
  const bookScope = params.bookScope?.trim().toUpperCase() || null;
  const chapterScope = params.chapterScope?.trim().toUpperCase() || null;
  const isAtlas = params.viewMode === "atlas";
  let effectiveBookParam = bookScope;

  if (params.target.kind === "preset" && params.target.presetId) {
    qs.set("preset", params.target.presetId);
  } else if (params.target.kind === "pack" && params.target.packId) {
    qs.set("pack", params.target.packId);
    const pack = catalog?.packs.find((p) => p.id === params.target.packId) ?? null;
    const rawShard = params.target.shard?.trim().toUpperCase() || null;
    if (isAtlas) {
      // Full-work Atlas is canonical for ?pack=<id>; omit redundant shard=ALL
      if (rawShard && rawShard !== FULL_PACK_BOOK_CODE && rawShard !== effectiveBookParam) {
        qs.set("shard", rawShard);
      }
    } else if (rawShard && rawShard !== FULL_PACK_BOOK_CODE) {
      if (!effectiveBookParam || effectiveBookParam === rawShard) {
        effectiveBookParam = rawShard;
      } else {
        qs.set("shard", rawShard);
      }
    } else if (pack?.kind === "sharded") {
      if (effectiveBookParam && pack.books?.[effectiveBookParam]) {
        // Fast-shard optimization for single-book diagram links
      } else {
        qs.set("shard", FULL_PACK_BOOK_CODE);
      }
    } else if (rawShard === FULL_PACK_BOOK_CODE) {
      qs.set("shard", FULL_PACK_BOOK_CODE);
    }
  }

  if (params.tab === "history") qs.set("tab", "history");
  if (params.viewMode === "atlas") {
    const impliedAtlas =
      params.target.kind === "pack" &&
      !chapterScope &&
      !params.chainName?.trim() &&
      (!params.hopScope || params.hopScope === "all");
    if (!impliedAtlas) qs.set("view", "atlas");
    if (params.granularity && params.granularity !== "chapters") {
      qs.set("gran", params.granularity);
    }
    if (params.atlasLayout === "ring") {
      qs.set("layout", "ring");
    }
  } else if (params.viewMode === "diagram") {
    const impliedDiagram =
      params.target.kind === "preset" ||
      Boolean(chapterScope) ||
      Boolean(params.chainName?.trim()) ||
      params.hopScope === "1" ||
      params.hopScope === "2" ||
      Boolean(effectiveBookParam);
    if (!impliedDiagram) qs.set("view", "diagram");
  }
  if (effectiveBookParam && BOOK_BY_CODE.has(effectiveBookParam)) qs.set("book", effectiveBookParam);
  if (chapterScope) {
    const parsedCh = parseRef(chapterScope);
    if (parsedCh && parsedCh.chapter !== null) {
      qs.set("chapter", `${parsedCh.book}.${parsedCh.chapter}`);
    }
  }
  const chain = params.chainName?.trim();
  if (chain) qs.set("chain", chain);
  const rawRef = params.ref?.trim();
  if (rawRef) {
    const parsed = parseRef(rawRef);
    qs.set("ref", parsed ? parsed.canonical : rawRef);
  }
  if (params.hopScope === "1" || params.hopScope === "2") qs.set("hop", params.hopScope);
  if (params.provenance && params.provenance !== "all") qs.set("prov", params.provenance);
  if (params.edgeKind && params.edgeKind !== "all") qs.set("kind", params.edgeKind);
  const q = params.query?.trim();
  if (q) qs.set("q", q);
  if (params.direction === "TB") qs.set("dir", "TB");

  const base = origin ? `${origin.replace(/\/+$/, "")}/graph` : "/graph";
  const queryStr = qs.toString();
  return queryStr ? `${base}?${queryStr}` : base;
}

/** Parses `/graph` query string into strongly-validated initial state for shared presets & library packs. */
export function parseGraphShareUrl(search: string): ParsedGraphShareUrl {
  const qs = new URLSearchParams(search);
  const presetId = qs.get("preset")?.trim() || null;
  const packId = qs.get("pack")?.trim() || null;
  const layerName = qs.get("layer")?.trim() || null;
  const rawShard = qs.get("shard")?.trim().toUpperCase() || null;
  const shard =
    rawShard && (rawShard === FULL_PACK_BOOK_CODE || BOOK_BY_CODE.has(rawShard)) ? rawShard : null;

  const kind: ParsedGraphShareUrl["kind"] = presetId
    ? "preset"
    : packId
      ? "pack"
      : layerName
        ? "layer"
        : "default";

  const rawBook = qs.get("book")?.trim().toUpperCase() || null;
  let bookScope = rawBook && BOOK_BY_CODE.has(rawBook) ? rawBook : null;

  const rawChapter = qs.get("chapter")?.trim() || null;
  const parsedCh = rawChapter ? parseRef(rawChapter) : null;
  const normChapter = parsedCh && parsedCh.chapter !== null ? `${parsedCh.book}.${parsedCh.chapter}` : null;

  let chapterScope: string | null = null;
  if (normChapter && (kind === "preset" || kind === "pack" || bookScope !== null)) {
    chapterScope = normChapter;
    if (!bookScope && parsedCh) bookScope = parsedCh.book;
  }

  const rawRef = qs.get("ref")?.trim() || null;
  const parsedRef = rawRef ? parseRef(rawRef) : null;
  const ref = parsedRef ? parsedRef.canonical : rawRef;

  const preferredChapter =
    (parsedRef && parsedRef.chapter !== null ? `${parsedRef.book}.${parsedRef.chapter}` : null) ??
    normChapter ??
    null;

  const rawHop = qs.get("hop")?.trim();
  const hopScope: HopScope = rawHop === "1" || rawHop === "2" ? rawHop : "all";

  const rawProv = qs.get("prov")?.trim();
  const provenance: ProvenanceFilter =
    rawProv === "trusted" || rawProv === "ai" || rawProv === "source" ? rawProv : "all";

  const rawKind = qs.get("kind")?.trim();
  const edgeKind: EdgeKindFilter =
    rawKind === "xref" || rawKind === "chain" || rawKind === "inline" ? rawKind : "all";

  const rawDir = qs.get("dir")?.trim().toUpperCase();
  const direction: GraphDirection = rawDir === "TB" ? "TB" : "LR";

  const rawView = qs.get("view")?.trim().toLowerCase();
  const viewMode: GraphViewMode | null =
    rawView === "atlas" ? "atlas" : rawView === "diagram" ? "diagram" : null;

  const rawGran = qs.get("gran")?.trim().toLowerCase();
  const granularity: AtlasGranularityParam | null =
    rawGran === "books" || rawGran === "chapters" || rawGran === "passages" ? rawGran : null;

  const rawLayout = qs.get("layout")?.trim().toLowerCase();
  const atlasLayout: AtlasLayoutParam = rawLayout === "ring" ? "ring" : "constellation";

  return {
    kind,
    presetId,
    packId,
    shard,
    layerName,
    tab: qs.get("tab") === "history" ? "history" : "xrefs",
    viewMode,
    granularity,
    atlasLayout,
    bookScope,
    chapterScope,
    preferredChapter,
    chainName: qs.get("chain")?.trim() || null,
    ref,
    hopScope,
    provenance,
    edgeKind,
    query: qs.get("q")?.trim() ?? "",
    direction,
  };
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

function refBookCode(ref: string): string {
  const dot = ref.indexOf(".");
  return (dot > 0 ? ref.slice(0, dot) : ref).toUpperCase();
}

function refChapterNumber(ref: string): number | null {
  const firstDot = ref.indexOf(".");
  if (firstDot < 0) return null;
  const rest = ref.slice(firstDot + 1);
  const m = /^(\d+)/.exec(rest);
  return m ? Number(m[1]) : null;
}

function refMatchesBook(ref: string, bookCode: string): boolean {
  return refBookCode(ref) === bookCode;
}

function refMatchesChapter(ref: string, chapterScope: string): boolean {
  const parsedScope = parseRef(chapterScope);
  if (!parsedScope || parsedScope.chapter === null) return false;
  if (refBookCode(ref) !== parsedScope.book) return false;
  const parsed = parseRef(ref);
  if (!parsed || parsed.chapter === null) return false;
  const endCh = parsed.endChapter ?? parsed.chapter;
  return parsedScope.chapter >= parsed.chapter && parsedScope.chapter <= endCh;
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
  const annotatedRefs = new Set<string>();
  const edgeKindPresence = new Set<XrefEdgeKind>();

  const explicitXrefPairs = new Set<string>();
  for (const art of doc.artifacts) {
    if (art.kind === "xref" && !art.id.startsWith("chain:")) {
      explicitXrefPairs.add(`${art.from}->${art.to}`);
      if (art.bidirectional) explicitXrefPairs.add(`${art.to}->${art.from}`);
    }
  }

  for (const art of doc.artifacts) {
    if (art.kind === "mark") {
      pushMap(marksByRef, art.ref, art);
      pushMap(blamesByRef, art.ref, art.blame);
      annotatedRefs.add(art.ref);
    } else if (art.kind === "note") {
      pushMap(notesByRef, art.ref, art);
      pushMap(blamesByRef, art.ref, art.blame);
      annotatedRefs.add(art.ref);
      art.inlineRefs.forEach((target, i) => {
        if (!target || target === art.ref) return;
        // Skip duplicate inline edge when an explicit `xref` already covers the same pair
        // (keeps Graph View clean when converted notes pair inline `[[REF]]` with `xref -> REF`).
        if (explicitXrefPairs.has(`${art.ref}->${target}`)) return;
        edgeKindPresence.add("inline");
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
      annotatedRefs.add(art.ref);
    } else if (art.kind === "xref") {
      // `parseDocument` already compiles `chain` hops into `artifacts` with `id: "chain:..."`
      if (art.id.startsWith("chain:")) continue;
      edgeKindPresence.add("xref");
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
      edgeKindPresence.add("chain");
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
  const allDocRefs = new Set<string>(unfilteredRefs);
  for (const r of annotatedRefs) allDocRefs.add(r);

  const normalizedBookScope = filter.bookScope?.trim().toUpperCase() || null;
  const normalizedChapterScope = filter.chapterScope?.trim().toUpperCase() || null;
  const effectiveBookForChapters =
    normalizedBookScope ?? (normalizedChapterScope ? refBookCode(normalizedChapterScope) : null);

  // Discover canonical books & chapters across the document (edges when present, else annotated refs)
  const refsForScopes = unfilteredRefs.size > 0 ? unfilteredRefs : annotatedRefs;
  const bookCounts = new Map<string, number>();
  const chapterCounts = new Map<number, number>();
  for (const r of refsForScopes) {
    const b = refBookCode(r);
    bookCounts.set(b, (bookCounts.get(b) ?? 0) + 1);
    if (effectiveBookForChapters && b === effectiveBookForChapters) {
      const ch = refChapterNumber(r);
      if (ch !== null) chapterCounts.set(ch, (chapterCounts.get(ch) ?? 0) + 1);
    }
  }
  const availableBooks: GraphBookSummary[] = [...bookCounts.entries()]
    .map(([code, count]) => ({
      code,
      name: BOOK_BY_CODE.get(code)?.name ?? code,
      count,
    }))
    .sort((a, b) => (BOOK_BY_CODE.get(a.code)?.order ?? 999) - (BOOK_BY_CODE.get(b.code)?.order ?? 999) || a.code.localeCompare(b.code));

  const availableChapters: GraphChapterSummary[] = effectiveBookForChapters
    ? [...chapterCounts.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([chapter, count]) => ({
          ref: `${effectiveBookForChapters}.${chapter}`,
          chapter,
          count,
        }))
    : [];

  // Discover available chains (narrowed to current book/chapter scope when active)
  const availableChains: GraphChainSummary[] = [];
  const seenChainNames = new Set<string>();
  for (const ch of doc.chains) {
    if (seenChainNames.has(ch.name)) continue;
    if (normalizedChapterScope && !ch.refs.some((r) => refMatchesChapter(r, normalizedChapterScope))) continue;
    if (!normalizedChapterScope && normalizedBookScope && !ch.refs.some((r) => refMatchesBook(r, normalizedBookScope))) {
      continue;
    }
    seenChainNames.add(ch.name);
    availableChains.push({ name: ch.name, count: ch.refs.length });
  }

  const availableEdgeKinds: XrefEdgeKind[] = (["xref", "chain", "inline"] as const).filter((k) =>
    edgeKindPresence.has(k),
  );

  // Filter edges cleanly
  const edgeKindFilter = filter.edgeKind ?? "all";
  const chainFilter = filter.chainName?.trim() || null;
  const rawQuery = filter.query?.trim() || "";
  const queryLower = rawQuery.toLowerCase();
  const queryParsedRef = rawQuery ? parseRef(rawQuery) : null;

  const refMatchesQuery = (ref: string): boolean => {
    if (!queryLower) return true;
    if (ref.toLowerCase().includes(queryLower)) return true;
    if (queryParsedRef && refInScope(ref, queryParsedRef.canonical)) return true;
    if (humanRefLabel(ref).toLowerCase().includes(queryLower)) return true;
    const bookName = BOOK_BY_CODE.get(refBookCode(ref))?.name;
    if (bookName && bookName.toLowerCase().includes(queryLower)) return true;
    const ms = marksByRef.get(ref);
    if (ms) {
      for (const m of ms) {
        if (m.tags.some((t) => t.toLowerCase().includes(queryLower))) return true;
        if (m.quote && m.quote.toLowerCase().includes(queryLower)) return true;
      }
    }
    const ns = notesByRef.get(ref);
    if (ns) {
      for (const n of ns) {
        if (n.tags.some((t) => t.toLowerCase().includes(queryLower))) return true;
        if (n.text.toLowerCase().includes(queryLower)) return true;
      }
    }
    const chs = chainsByRef.get(ref);
    if (chs) {
      for (const c of chs) {
        if (c.name.toLowerCase().includes(queryLower)) return true;
      }
    }
    return false;
  };

  let filteredEdges = allEdges.filter((e) => {
    if (filter.provenance !== "all") {
      const p = classifyBlame(e.blame);
      if (filter.provenance === "trusted") {
        if (p !== "human" && p !== "verified") return false;
      } else if (p !== filter.provenance) {
        return false;
      }
    }
    if (edgeKindFilter !== "all" && e.kind !== edgeKindFilter) return false;
    if (chainFilter && e.chainName !== chainFilter) return false;
    if (normalizedChapterScope) {
      if (!refMatchesChapter(e.fromRef, normalizedChapterScope) && !refMatchesChapter(e.toRef, normalizedChapterScope)) {
        return false;
      }
    } else if (normalizedBookScope) {
      if (!refMatchesBook(e.fromRef, normalizedBookScope) && !refMatchesBook(e.toRef, normalizedBookScope)) {
        return false;
      }
    }
    if (queryLower) {
      const edgeSelfMatches =
        (e.chainName && e.chainName.toLowerCase().includes(queryLower)) ||
        e.rel.toLowerCase().includes(queryLower) ||
        e.blame.by.toLowerCase().includes(queryLower);
      if (!edgeSelfMatches && !refMatchesQuery(e.fromRef) && !refMatchesQuery(e.toRef)) {
        return false;
      }
    }
    return true;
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

  // Record unbudgeted scope adjacency in O(E) so Inspector always shows every real connection
  const scopeRefs = new Set<string>();
  const scopeOutgoingByRef = new Map<string, XrefGraphEdge[]>();
  const scopeIncomingByRef = new Map<string, XrefGraphEdge[]>();
  const scopeAdjEdgesByNodeId = new Map<string, XrefGraphEdge[]>();
  const nodeIdToRef = new Map<string, string>();

  for (const e of filteredEdges) {
    scopeRefs.add(e.fromRef);
    scopeRefs.add(e.toRef);
    nodeIdToRef.set(e.fromNodeId, e.fromRef);
    nodeIdToRef.set(e.toNodeId, e.toRef);
    pushMap(scopeOutgoingByRef, e.fromRef, e);
    if (e.bidirectional) pushMap(scopeOutgoingByRef, e.toRef, e);
    pushMap(scopeIncomingByRef, e.toRef, e);
    if (e.bidirectional) pushMap(scopeIncomingByRef, e.fromRef, e);
    pushMap(scopeAdjEdgesByNodeId, e.fromNodeId, e);
    if (e.toNodeId !== e.fromNodeId) pushMap(scopeAdjEdgesByNodeId, e.toNodeId, e);
  }

  let totalScopeNodes = scopeRefs.size;
  const totalScopeEdges = filteredEdges.length;
  let truncated = false;
  let budgetAnchorNodeId: string | null = null;
  let isAnnotatedFallback = false;

  const maxNodes = filter.maxNodes;
  const maxEdges = filter.maxEdges;

  // Deterministic neighborhood budgeting when a large library scope exceeds clean render bounds
  if (
    filteredEdges.length > 0 &&
    ((maxNodes !== undefined && scopeRefs.size > maxNodes) ||
      (maxEdges !== undefined && filteredEdges.length > maxEdges))
  ) {
    const nodeLimit = maxNodes ?? scopeRefs.size;
    const edgeLimit = maxEdges ?? filteredEdges.length;

    const scoreAnchor = (nid: string): number => {
      const ref = nodeIdToRef.get(nid) ?? "";
      const deg = scopeAdjEdgesByNodeId.get(nid)?.length ?? 0;
      const inChapter = normalizedChapterScope && refMatchesChapter(ref, normalizedChapterScope) ? 500 : 0;
      const inBook = normalizedBookScope && refMatchesBook(ref, normalizedBookScope) ? 200 : 0;
      const hasNotes = (notesByRef.get(ref)?.length ?? 0) > 0 ? 15 : 0;
      const hasMarks = (marksByRef.get(ref)?.length ?? 0) > 0 ? 15 : 0;
      return inChapter + inBook + hasNotes + hasMarks + deg * 4;
    };

    let anchorId: string | null =
      filter.focusNodeId && scopeAdjEdgesByNodeId.has(filter.focusNodeId) ? filter.focusNodeId : null;
    if (!anchorId) {
      let bestScore = -1;
      for (const nid of [...scopeAdjEdgesByNodeId.keys()].sort((a, b) =>
        compareRefsCanonical(nodeIdToRef.get(a) ?? a, nodeIdToRef.get(b) ?? b),
      )) {
        const sc = scoreAnchor(nid);
        if (sc > bestScore) {
          bestScore = sc;
          anchorId = nid;
        }
      }
    }

    if (anchorId) {
      budgetAnchorNodeId = anchorId;
      const keptNodes = new Set<string>();
      const keptEdgeIds = new Set<string>();
      const keptEdges: XrefGraphEdge[] = [];

      const expandComponentFrom = (seedId: string) => {
        keptNodes.add(seedId);
        const queue: string[] = [seedId];
        let head = 0;

        while (head < queue.length && keptNodes.size < nodeLimit && keptEdges.length < edgeLimit) {
          const cur = queue[head++];
          const incident = [...(scopeAdjEdgesByNodeId.get(cur) ?? [])].sort((a, b) => {
            const nbA = a.fromNodeId === cur ? a.toNodeId : a.fromNodeId;
            const nbB = b.fromNodeId === cur ? b.toNodeId : b.fromNodeId;
            const diff = scoreAnchor(nbB) - scoreAnchor(nbA);
            if (diff !== 0) return diff;
            return compareRefsCanonical(nodeIdToRef.get(nbA) ?? nbA, nodeIdToRef.get(nbB) ?? nbB);
          });

          for (const e of incident) {
            if (keptEdges.length >= edgeLimit) break;
            const nb = e.fromNodeId === cur ? e.toNodeId : e.fromNodeId;
            if (!keptNodes.has(nb)) {
              if (keptNodes.size >= nodeLimit) continue;
              keptNodes.add(nb);
              queue.push(nb);
            }
            if (!keptEdgeIds.has(e.id)) {
              keptEdgeIds.add(e.id);
              keptEdges.push(e);
            }
          }
        }
      };

      expandComponentFrom(anchorId);

      // If the anchor sits in a tiny disconnected component during broad browsing,
      // include additional top-scoring components up to a readable cluster size.
      if (filter.hopScope === "all" && keptNodes.size < Math.min(nodeLimit, 28) && keptEdges.length < edgeLimit) {
        const rankedSeeds = [...scopeAdjEdgesByNodeId.keys()]
          .filter((id) => !keptNodes.has(id))
          .sort((a, b) => {
            const diff = scoreAnchor(b) - scoreAnchor(a);
            if (diff !== 0) return diff;
            return compareRefsCanonical(nodeIdToRef.get(a) ?? a, nodeIdToRef.get(b) ?? b);
          });
        for (const seed of rankedSeeds) {
          if (keptNodes.size >= nodeLimit || keptEdges.length >= edgeLimit) break;
          if (keptNodes.has(seed)) continue;
          expandComponentFrom(seed);
        }
      }

      // Include any remaining induced edges among the already-selected nodes up to edgeLimit
      if (keptEdges.length < edgeLimit) {
        for (const e of filteredEdges) {
          if (keptEdges.length >= edgeLimit) break;
          if (keptNodes.has(e.fromNodeId) && keptNodes.has(e.toNodeId) && !keptEdgeIds.has(e.id)) {
            keptEdgeIds.add(e.id);
            keptEdges.push(e);
          }
        }
      }

      filteredEdges = keptEdges;
      truncated = keptNodes.size < scopeRefs.size || keptEdges.length < totalScopeEdges;
    }
  }

  let activeRefs: string[];
  if (filteredEdges.length > 0) {
    const refSet = new Set<string>();
    for (const e of filteredEdges) {
      refSet.add(e.fromRef);
      refSet.add(e.toRef);
    }
    activeRefs = [...refSet].sort(compareRefsCanonical);
  } else if (filter.includeIsolated && annotatedRefs.size > 0 && !chainFilter && edgeKindFilter === "all") {
    // Notes/marks-only libraries (e.g. Tischendorf Notes, YouVersion highlights) surface annotated passages cleanly
    const matchingIsolated: string[] = [];
    for (const ref of annotatedRefs) {
      if (filter.provenance !== "all") {
        const p = mergeProvenance(blamesByRef.get(ref) ?? []);
        if (filter.provenance === "trusted") {
          if (p !== "human" && p !== "verified") continue;
        } else if (p !== filter.provenance) {
          continue;
        }
      }
      if (normalizedChapterScope && !refMatchesChapter(ref, normalizedChapterScope)) continue;
      if (!normalizedChapterScope && normalizedBookScope && !refMatchesBook(ref, normalizedBookScope)) continue;
      if (queryLower && !refMatchesQuery(ref)) continue;
      matchingIsolated.push(ref);
    }
    matchingIsolated.sort(compareRefsCanonical);
    totalScopeNodes = matchingIsolated.length;
    const isolatedLimit = maxNodes !== undefined ? Math.min(maxNodes, 32) : undefined;
    if (isolatedLimit !== undefined && matchingIsolated.length > isolatedLimit) {
      const focusIdx = filter.focusNodeId
        ? matchingIsolated.findIndex((r) => refToNodeId(r) === filter.focusNodeId)
        : -1;
      const start =
        focusIdx >= 0
          ? Math.max(0, Math.min(focusIdx - Math.floor(isolatedLimit / 2), matchingIsolated.length - isolatedLimit))
          : 0;
      activeRefs = matchingIsolated.slice(start, start + isolatedLimit);
      truncated = true;
      budgetAnchorNodeId = activeRefs[focusIdx >= 0 ? focusIdx - start : 0]
        ? refToNodeId(activeRefs[focusIdx >= 0 ? focusIdx - start : 0])
        : null;
    } else {
      activeRefs = matchingIsolated;
    }
    isAnnotatedFallback = activeRefs.length > 0;
  } else {
    activeRefs = [];
  }

  // O(E) index of rendered edges per ref
  const renderedOutgoingByRef = new Map<string, XrefGraphEdge[]>();
  const renderedIncomingByRef = new Map<string, XrefGraphEdge[]>();
  const renderedBlamesByRef = new Map<string, Blame[]>();
  for (const e of filteredEdges) {
    pushMap(renderedOutgoingByRef, e.fromRef, e);
    if (e.bidirectional) pushMap(renderedOutgoingByRef, e.toRef, e);
    pushMap(renderedIncomingByRef, e.toRef, e);
    if (e.bidirectional) pushMap(renderedIncomingByRef, e.fromRef, e);
    pushMap(renderedBlamesByRef, e.fromRef, e.blame);
    pushMap(renderedBlamesByRef, e.toRef, e.blame);
  }

  const nodes: XrefGraphNode[] = [];
  const nodeById = new Map<string, XrefGraphNode>();
  const nodeByRef = new Map<string, XrefGraphNode>();

  for (const ref of activeRefs) {
    const parsed = parseRef(ref);
    const bookCode = parsed?.book ?? refBookCode(ref) ?? "UNK";
    const bookMeta = BOOK_BY_CODE.get(bookCode);
    const nodeId = refToNodeId(ref);
    const outgoing = renderedOutgoingByRef.get(ref) ?? [];
    const incoming = renderedIncomingByRef.get(ref) ?? [];
    const allOutgoing = scopeOutgoingByRef.get(ref) ?? outgoing;
    const allIncoming = scopeIncomingByRef.get(ref) ?? incoming;
    const edgeBlames = renderedBlamesByRef.get(ref) ?? [];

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
      allOutgoing,
      allIncoming,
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
    totalScopeNodes,
    totalScopeEdges,
    truncated,
    budgetAnchorNodeId,
    isAnnotatedFallback,
    availableBooks,
    availableChapters,
    availableChains,
    availableEdgeKinds,
    allDocRefs,
  };
}

/** Picks the richest initial hub node (preferring loaded Scripture + marks/notes + degree). */
export function pickDefaultXrefNodeId(graph: XrefGraph, translation: Translation = "BSB"): string | null {
  if (graph.budgetAnchorNodeId && graph.nodeById.has(graph.budgetAnchorNodeId)) {
    return graph.budgetAnchorNodeId;
  }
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
    readonly maxChars?: number;
  } = {},
): string {
  const dir = options.direction ?? "LR";
  const groupByBook = options.groupByBook ?? true;
  const selectedId = options.selectedNodeId ?? null;
  const charLimit = options.maxChars ?? MAX_MERMAID_CHARS;
  const lines: string[] = [`flowchart ${dir}`];

  if (graph.nodes.length === 0) {
    lines.push(`  EMPTY["No passages match the active filter"]`);
    return lines.join("\n");
  }

  // Detect uniform single-source library graphs so we don't repeat a 35-char source slug on every edge
  const uniqueSources = new Set<string>();
  let hasNonSourceEdge = false;
  for (const e of graph.edges) {
    const prov = classifyBlame(e.blame);
    if (prov === "source") uniqueSources.add(e.blame.actorId);
    else hasNonSourceEdge = true;
  }
  const omitRedundantSourceSlug = !hasNonSourceEdge && uniqueSources.size === 1;

  const nodeDecl = (n: XrefGraphNode): string => {
    const counts: string[] = [];
    if (n.notes.length > 0) counts.push(`${n.notes.length}n`);
    if (n.marks.length > 0) counts.push(`${n.marks.length}m`);
    const meta = counts.length > 0 ? ` · ${counts.join(" ")}` : "";
    return `${n.nodeId}["${escapeMermaidQuoted(`${n.label}${meta}`)}"]`;
  };

  let totalChars = lines[0].length;
  const pushLine = (line: string): boolean => {
    if (totalChars + line.length + 1 > charLimit) return false;
    lines.push(line);
    totalChars += line.length + 1;
    return true;
  };

  const emittedNodeIds = new Set<string>();
  const isEdgeLessGrid = graph.edges.length === 0 && graph.nodes.length > 1;
  const gridCols = dir === "LR" ? 4 : 3;

  const emitGridRows = (targetNodes: readonly XrefGraphNode[], indent: string): void => {
    for (let i = 0; i < targetNodes.length; i += gridCols) {
      const slice = targetNodes.slice(i, i + gridCols);
      const rowExpr = slice.map((n) => nodeDecl(n)).join(" ~~~ ");
      if (!pushLine(`${indent}${rowExpr}`)) break;
      for (const n of slice) emittedNodeIds.add(n.nodeId);
    }
  };

  if (groupByBook) {
    const byBook = new Map<string, XrefGraphNode[]>();
    for (const n of graph.nodes) pushMap(byBook, n.book, n);
    for (const [bookCode, bookNodes] of byBook.entries()) {
      const headerLine = `  subgraph BK_${bookCode}["${escapeMermaidQuoted(`${bookNodes[0].bookName} (${bookNodes[0].testament})`)}"]`;
      const estChars = headerLine.length + bookNodes.length * 48 + 12;
      if (totalChars + estChars > charLimit - 2000 && emittedNodeIds.size > 0) break;
      pushLine(headerLine);
      if (isEdgeLessGrid) {
        emitGridRows(bookNodes, "    ");
      } else {
        for (const n of bookNodes) {
          if (!pushLine(`    ${nodeDecl(n)}`)) break;
          emittedNodeIds.add(n.nodeId);
        }
      }
      pushLine("  end");
    }
  } else if (isEdgeLessGrid) {
    emitGridRows(graph.nodes, "  ");
  } else {
    for (const n of graph.nodes) {
      if (!pushLine(`  ${nodeDecl(n)}`)) break;
      emittedNodeIds.add(n.nodeId);
    }
  }

  const seenEdges = new Set<string>();
  const classReserve = emittedNodeIds.size * 38;
  for (const e of graph.edges) {
    if (!emittedNodeIds.has(e.fromNodeId) || !emittedNodeIds.has(e.toNodeId)) continue;
    const prov = classifyBlame(e.blame);
    const key = `${e.fromNodeId}|${e.toNodeId}|${e.kind}|${e.rel}|${prov}|${e.bidirectional}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);

    const baseLbl =
      e.kind === "chain"
        ? e.rel === "see"
          ? "chain"
          : e.rel
        : e.kind === "inline"
          ? "note"
          : e.rel;
    const lblParts = [baseLbl];
    if (prov === "ai") lblParts.push("AI");
    else if (prov === "source" && !omitRedundantSourceSlug) {
      const compactActor =
        e.blame.actorId.length > 16 ? e.blame.actorId.slice(0, 15).trimEnd() + "…" : e.blame.actorId;
      lblParts.push(compactActor);
    }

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

    const edgeLine = `  ${e.fromNodeId} ${arrow}|"${escapeMermaidQuoted(lblParts.join(" · "))}"| ${e.toNodeId}`;
    if (totalChars + edgeLine.length + 1 + classReserve > charLimit) break;
    pushLine(edgeLine);
  }

  for (const n of graph.nodes) {
    if (!emittedNodeIds.has(n.nodeId)) continue;
    const cls = selectedId === n.nodeId ? `node-${n.provenance},is-selected` : `node-${n.provenance}`;
    pushLine(`  class ${n.nodeId} ${cls}`);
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
    label: e.chainName ? `${e.rel} · ${e.chainName}` : `${e.rel} (${formatActorDisplay(e.blame.by)})`,
  }));

  return JSON.stringify({ nodes: canvasNodes, edges: canvasEdges }, null, 2);
}

function summarizeDocStats(source: string): CommitArtifactStats {
  if (source.length > LARGE_GRAPH_SOURCE_BYTES) {
    let lines = 0;
    let pos = 0;
    while (pos < source.length) {
      const nl = source.indexOf("\n", pos);
      const end = nl < 0 ? source.length : nl;
      if (end > pos) lines++;
      pos = end + 1;
    }
    return { marks: 0, xrefs: 0, notes: 0, reads: 0, chains: 0, lines };
  }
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
    hasSemanticLeafChanges(last.source, currentSource) ||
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
    const skipHeavyDiff =
      entry.source.length > LARGE_GRAPH_SOURCE_BYTES || (prev?.source.length ?? 0) > LARGE_GRAPH_SOURCE_BYTES;
    const diff = skipHeavyDiff ? [] : computeSemanticLeafDiff(prev ? prev.source : "", entry.source);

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

/**
 * Extracts the real snapshot history of a specific imported `.leaf` space across
 * saved workspace commits (filtering strictly to commits where that layer changed).
 */
export function buildLayerHistoryGraph(
  workspaceCommits: readonly SavedCommit[],
  layerId: string,
  layerName: string,
  currentSource: string,
): HistoryGraph {
  const normName = layerName.trim().toLowerCase();
  const layerCommits: SavedCommit[] = [];
  let prevLayerSource: string | null = null;
  for (const c of workspaceCommits) {
    const match = c.layers.find((l) => l.id === layerId || l.name.trim().toLowerCase() === normName);
    if (!match) continue;
    if (prevLayerSource !== null && match.source === prevLayerSource) continue;
    prevLayerSource = match.source;
    layerCommits.push({
      id: `${c.id}:${layerId}`,
      message: c.message,
      timestampSec: c.timestampSec,
      source: match.source,
      layers: [],
    });
  }
  // Avoid heavy semantic comparison on multi-megabyte immutable library layers
  if (currentSource.length > LARGE_GRAPH_SOURCE_BYTES) {
    const stats = summarizeDocStats(currentSource);
    const node: HistoryCommitNode = {
      commitId: "working",
      rawId: layerId,
      index: 0,
      message: `${layerName} (reference snapshot)`,
      timestampSec: layerCommits[layerCommits.length - 1]?.timestampSec ?? null,
      isWorking: true,
      isHead: false,
      source: currentSource,
      layers: [],
      stats,
      delta: {
        addedLines: 0,
        removedLines: 0,
        changedRefs: [],
        marksDelta: 0,
        xrefsDelta: 0,
        notesDelta: 0,
        readsDelta: 0,
        chainsDelta: 0,
      },
      diff: [],
    };
    return {
      commits: [node],
      commitById: new Map([[node.commitId, node]]),
      hasWorkingChanges: false,
      savedCommitCount: layerCommits.length,
    };
  }
  return buildHistoryGraph(layerCommits, currentSource, []);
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
