import fs from "node:fs";
import path from "node:path";
import { register, render } from "pele/core";
import flowchart from "pele/diagrams/flowchart";
import gitGraph from "pele/diagrams/gitGraph";
import worker from "../worker/index";
import { setWorkerWasmInstanceForTest } from "../worker/wasm";
import { buildDiffHunks, styleLeafDiffLine, summarizeDiff } from "../src/core/diff";
import { buildLeafAtlas, extractScopedLeafDocument, getLayerScopeIndex, parseDocument } from "../src/core/parser";
import type { LibraryCatalog } from "../src/core/leaf-library";
import { PRESETS } from "../src/core/presets";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import {
  computeAtlasNodeScreenRadius,
  findClosestAtlasNode,
  prepareAtlasLayer,
  type AtlasRenderNode,
} from "../src/extensions/graph-atlas";
import {
  computeSemanticLeafDiff,
  hasSemanticLeafChanges,
  mergeDocuments,
  safeCanonicalizeDocument,
  summarizeSemanticLeafDiff,
} from "../src/core/workspace";
import {
  buildGraphShareUrl,
  buildHistoryGraph,
  buildLayerHistoryGraph,
  buildXrefGraph,
  computeLineDiff,
  DEFAULT_GRAPH_MAX_EDGES,
  DEFAULT_GRAPH_MAX_NODES,
  emitHistoryMermaid,
  emitXrefJsonCanvas,
  emitXrefMermaid,
  formatSourceActorLabel,
  formatSpaceSourceLabel,
  MAX_MERMAID_CHARS,
  parseGraphShareUrl,
  pickDefaultXrefNodeId,
  refToNodeId,
  resolveLibraryPackForLayer,
} from "../src/extensions/graph-model";
import type { SavedCommit } from "../src/storage";

await initInterleafWasm();
register(flowchart, gitGraph);

let checks = 0;
function assert(cond: boolean, msg: string): void {
  checks++;
  if (!cond) throw new Error(`GRAPH CHECK FAIL: ${msg}`);
}

for (const preset of PRESETS) {
  const doc = parseDocument(preset.source);
  const graph = buildXrefGraph(doc);
  const mmd1 = emitXrefMermaid(graph, { direction: "LR", groupByBook: true, selectedNodeId: graph.nodes[0]?.nodeId ?? null });
  const mmd2 = emitXrefMermaid(graph, { direction: "LR", groupByBook: true, selectedNodeId: graph.nodes[0]?.nodeId ?? null });
  const r1 = render(mmd1);
  const r2 = render(mmd2);

  assert(r1.svg.includes("<svg"), `${preset.id}: flowchart SVG rendered`);
  assert(r1.svg === r2.svg, `${preset.id}: flowchart SVG is byte-for-byte deterministic`);
  for (const n of graph.nodes) {
    assert(r1.svg.includes(`data-id="${n.nodeId}"`), `${preset.id}: clickable node data-id="${n.nodeId}"`);
  }

  const c1 = emitXrefJsonCanvas(graph);
  const c2 = emitXrefJsonCanvas(graph);
  assert(c1 === c2, `${preset.id}: JSON Canvas output is deterministic`);
  const parsedCanvas = JSON.parse(c1) as { nodes?: unknown[]; edges?: unknown[] };
  assert(Array.isArray(parsedCanvas.nodes) && Array.isArray(parsedCanvas.edges), `${preset.id}: JSON Canvas v1.0 shape`);
}

// 1-hop, proposed-AI filter, no duplicate chain edges, and rich default node selection
const romDoc = parseDocument(PRESETS[0].source);
const fullRom = buildXrefGraph(romDoc);
const gen315 = fullRom.nodeByRef.get("GEN.3.15");
assert(Boolean(gen315) && gen315!.outgoing.length === 1, `GEN.3.15 should have 1 deduplicated chain hop, got ${gen315?.outgoing.length}`);
const defaultId = pickDefaultXrefNodeId(fullRom, "BSB");
assert(defaultId === fullRom.nodeByRef.get("ROM.8.1-2")?.nodeId, `default hub should be ROM.8.1-2, got ${defaultId}`);

const rom81 = fullRom.nodeByRef.get("ROM.8.1-2");
assert(Boolean(rom81), "ROM.8.1-2 node exists");
const localRom = buildXrefGraph(romDoc, {
  provenance: "all",
  focusNodeId: rom81!.nodeId,
  hopScope: "1",
});
assert(localRom.nodes.length < fullRom.nodes.length && localRom.nodes.length >= 4, "1-hop focus narrows graph");

const aiRom = buildXrefGraph(romDoc, { provenance: "ai", focusNodeId: null, hopScope: "all" });
assert(aiRom.edges.length > 0 && aiRom.edges.every((e) => e.blame.actorKind === "ai" && e.blame.status === "proposed"), "AI filter isolates proposed AI links");

// Honest history: 0 saved commits -> single working node (no fabricated commits)
const emptyHist = buildHistoryGraph([], PRESETS[0].source, []);
assert(emptyHist.savedCommitCount === 0 && emptyHist.commits.length === 1 && emptyHist.commits[0].commitId === "working", "0 saved commits emits honest working node only");

// Multi-commit gitGraph rendering, determinism, LCS diff, and clickable commit IDs
const sampleCommits: SavedCommit[] = [
  { id: "k1", message: "Initial Romans 8", timestampSec: 1734200000, source: 'by human:dylan\n\n@ROM.8.1\n  mark blue "no condemnation"\n', layers: [] },
  { id: "k2", message: "Add TSK xref", timestampSec: 1734250000, source: 'by human:dylan\n\n@ROM.8.1\n  mark blue "no condemnation"\n  xref -> ROM.5.1 [by source:tsk]\n', layers: [] },
];
const hist = buildHistoryGraph(sampleCommits, PRESETS[0].source, []);
assert(hist.commits.length === 3 && hist.commits[1].delta.xrefsDelta === 1, "history builds commits + working tree with accurate xref delta");
const h1 = render(emitHistoryMermaid(hist, { direction: "LR", selectedCommitId: "c2" }));
const h2 = render(emitHistoryMermaid(hist, { direction: "LR", selectedCommitId: "c2" }));
assert(h1.svg === h2.svg && h1.svg.includes("pele-gitGraph"), "gitGraph SVG is deterministic");
for (const c of hist.commits) {
  assert(h1.svg.includes(`data-id="${c.commitId}"`), `clickable gitGraph commit data-id="${c.commitId}"`);
}

const diff = computeLineDiff("a\nb\nc", "a\nb2\nc\nd");
assert(diff.some((d) => d.kind === "del" && d.text === "b") && diff.some((d) => d.kind === "add" && d.text === "b2") && diff.some((d) => d.kind === "add" && d.text === "d"), "LCS diff detects edits and additions");

// Verify shared syntax-colored diff + word-level inline spans + hunks
const leafDiff = summarizeDiff(
  '@ROM.8.1\n  mark blue "no condemnation" #grace\n',
  '@ROM.8.1\n  mark gold "no condemnation" #justification\n',
  2,
);
assert(leafDiff.added === 1 && leafDiff.removed === 1 && leafDiff.hunks.length === 1, "summarizeDiff computes accurate hunks and counts");
const addRow = leafDiff.lines.find((l) => l.kind === "add");
assert(Boolean(addRow?.inlineSpans?.some((s) => s.changed && s.text.includes("gold"))), "paired word-level inline span highlights changed style");
const styledSegs = styleLeafDiffLine(addRow!);
assert(styledSegs.some((s) => s.tokenKind === "tag" && s.changed) && styledSegs.some((s) => s.tokenKind === "kw" && !s.changed), "styleLeafDiffLine intersects .leaf syntax tokens with inline change spans");
assert(buildDiffHunks(leafDiff.lines, 1)[0].header.startsWith("@@ -1,"), "hunk header formats line ranges");

// Regression checks: tag-order swaps & block reorderings never trigger false working changes or diff noise
const unsortedHead = [
  'title "DPS Prim Library"',
  "v11n eng",
  "by human:dylan",
  "",
  "@ACT.20.7",
  "  mark underline #saved #route-bible [date 2026-10-24]",
  "  note: #route-bible [date 2026-10-07]",
  "    - Paul spoke with the believers.",
  "",
  "@ROM.5.3-5",
  "  mark gold #route-bible [date 2026-11-03]",
  "  mark underline #saved #route-bible [date 2026-10-24]",
  "",
].join("\n");
const sortedTagOnly = unsortedHead.replaceAll("#saved #route-bible", "#route-bible #saved");

assert(!hasSemanticLeafChanges(unsortedHead, sortedTagOnly), "tag-order-only swap has 0 semantic changes");
const tagSwapSummary = summarizeSemanticLeafDiff(unsortedHead, sortedTagOnly, 2);
assert(
  tagSwapSummary.added === 0 && tagSwapSummary.removed === 0 && tagSwapSummary.hunks.length === 0,
  `tag-order-only swap must produce empty diff (got +${tagSwapSummary.added}/-${tagSwapSummary.removed})`,
);
const tagSwapHistory = buildHistoryGraph(
  [{ id: "h1", message: "HEAD", timestampSec: 1734200000, source: unsortedHead, layers: [] }],
  sortedTagOnly,
  [],
);
assert(
  !tagSwapHistory.hasWorkingChanges && tagSwapHistory.commits.length === 1,
  "buildHistoryGraph must not mark tag-order-only swap as uncommitted working changes",
);

// Mixed real edit + legacy tag-order swap: diff must show ONLY the real change and 0 tag-swap lines
const withExtraNote = `${unsortedHead}\n@ROM.8.1\n  note "No condemnation in Christ." #grace\n`;
const editedAndSorted = sortedTagOnly;
assert(hasSemanticLeafChanges(withExtraNote, editedAndSorted), "real note deletion must register as semantic change");
const mixedDiff = summarizeSemanticLeafDiff(withExtraNote, editedAndSorted, 2);
const changedLines = mixedDiff.lines.filter((l) => l.kind !== "context");
assert(
  changedLines.some((l) => l.kind === "del" && l.text.includes("No condemnation in Christ.")),
  "mixed semantic diff must retain real deleted note",
);
assert(
  !changedLines.some((l) => l.text.includes("mark underline")),
  `mixed semantic diff must exclude untouched tag-swapped lines (got: ${changedLines.map((l) => l.text).join(" | ")})`,
);
assert(
  computeSemanticLeafDiff(unsortedHead, sortedTagOnly).every((l) => l.kind === "context"),
  "computeSemanticLeafDiff returns context-only lines for tag swaps",
);

// Empty base vs non-empty doc must never fabricate default header deletions
const initialDiff = summarizeSemanticLeafDiff("", sortedTagOnly, 2);
assert(initialDiff.removed === 0 && initialDiff.added > 0, "empty base semantic diff must have 0 removals");

// Syntax errors fall back to raw diff so broken edits in the script editor are never silently hidden
const brokenDraft = `${sortedTagOnly}\n@ROM.8.1\n  mark bogus_style #grace\n`;
assert(hasSemanticLeafChanges(sortedTagOnly, brokenDraft), "parse errors must still surface as uncommitted edits");
const brokenDiff = summarizeSemanticLeafDiff(sortedTagOnly, brokenDraft, 2);
assert(
  brokenDiff.lines.some((l) => l.kind === "add" && l.text.includes("mark bogus_style")),
  "parse errors must remain visible in diff output",
);
assert(
  safeCanonicalizeDocument(brokenDraft).includes("mark bogus_style"),
  "safeCanonicalizeDocument must never silently strip lines when the document has syntax errors",
);
assert(
  safeCanonicalizeDocument(unsortedHead) === safeCanonicalizeDocument(sortedTagOnly),
  "safeCanonicalizeDocument must canonicalize valid documents identically regardless of tag order",
);

// --- Imported Library & Large-Scale Graph Support Checks ---

// 1. Rust LayerIndexStore scopeIndex & extractScopedLeafDocument on multi-book library sources
const multiBookLibLines: string[] = [
  'title "Mock Reformed Library"',
  "v11n eng",
  "by source:westminster-confession-of-faith",
  "",
  "@GEN.1.1",
  "  note: #creation #wcf",
  "    God created all things out of nothing. See [[JHN.1.1]] and [[HEB.11.3]].",
  "",
  "@PSA.23.1",
  "  note: #providence #wcf",
  "    The Lord shepherds his people. See [[JHN.10.11]].",
  "",
  "@ROM.8.1",
  "  note: #justification #wcf",
  "    No condemnation in Christ. See [[GEN.3.15]] and [[ROM.5.1]].",
  "  xref -> ROM.5.1 [rel see]",
  "",
  "@ROM.8.28",
  "  note: #providence #wcf",
  "    All things work together for good.",
  "",
  "@ROM.9.16",
  "  note: #election #wcf",
  "    Depends not on human will.",
  "",
  'chain "WCF 11.1 — Of Justification"',
  "  ROM.3.24 -> ROM.5.1 -> ROM.8.1",
  "",
  'chain "WCF 5.1 — Of Providence"',
  "  GEN.1.1 -> PSA.23.1 -> ROM.8.28",
  "",
];
const multiBookLibSrc = multiBookLibLines.join("\n");
const scopeIdx = getLayerScopeIndex(multiBookLibSrc);
assert(
  scopeIdx.totalBlocks === 5 &&
    scopeIdx.extraCount === 2 &&
    scopeIdx.books.map((b) => b.code).join(",") === "GEN,PSA,ROM" &&
    scopeIdx.books[2].chapters.join(",") === "8,9",
  `getLayerScopeIndex must return canonical books & chapters (got ${JSON.stringify(scopeIdx)})`,
);
const rom8Slice = extractScopedLeafDocument(multiBookLibSrc, "chapter", "ROM.8", true);
assert(
  rom8Slice.includes("by source:westminster-confession-of-faith") &&
    rom8Slice.includes("@ROM.8.1") &&
    rom8Slice.includes("@ROM.8.28") &&
    !rom8Slice.includes("@ROM.9.16") &&
    !rom8Slice.includes("@PSA.23.1") &&
    rom8Slice.includes('chain "WCF 11.1'),
  "extractScopedLeafDocument preserves header, requested chapter blocks, and chains",
);

// 2. Book scope, Chapter scope, Chain isolation, Edge kind filter, and query search
const libDoc = parseDocument(multiBookLibSrc);
const libFull = buildXrefGraph(libDoc);
assert(
  libFull.availableBooks.length >= 5 &&
    libFull.availableChains.length === 2 &&
    libFull.availableEdgeKinds.includes("xref") &&
    libFull.availableEdgeKinds.includes("chain") &&
    libFull.availableEdgeKinds.includes("inline"),
  "buildXrefGraph discovers books, chains, and all 3 edge kinds",
);

const romBookGraph = buildXrefGraph(libDoc, {
  provenance: "all",
  focusNodeId: null,
  hopScope: "all",
  bookScope: "ROM",
});
assert(
  romBookGraph.nodeByRef.has("ROM.8.1") &&
    romBookGraph.nodeByRef.has("GEN.3.15") &&
    !romBookGraph.nodeByRef.has("HEB.11.3"),
  "bookScope keeps cross-book links touching ROM while excluding unrelated books",
);

const chainOnly = buildXrefGraph(libDoc, {
  provenance: "all",
  focusNodeId: null,
  hopScope: "all",
  chainName: "WCF 11.1 — Of Justification",
});
assert(
  chainOnly.nodes.length === 3 &&
    chainOnly.edges.length === 2 &&
    chainOnly.edges.every((e) => e.chainName === "WCF 11.1 — Of Justification"),
  `chainName filter isolates doctrinal chain cleanly (got ${chainOnly.nodes.length} nodes, ${chainOnly.edges.length} edges)`,
);

const inlineOnly = buildXrefGraph(libDoc, {
  provenance: "all",
  focusNodeId: null,
  hopScope: "all",
  edgeKind: "inline",
});
assert(
  inlineOnly.edges.length > 0 && inlineOnly.edges.every((e) => e.kind === "inline"),
  "edgeKind=inline isolates commentary [[REF]] links",
);

const queryFiltered = buildXrefGraph(libDoc, {
  provenance: "all",
  focusNodeId: null,
  hopScope: "all",
  query: "#providence",
});
assert(
  queryFiltered.edges.length > 0 && queryFiltered.nodeByRef.has("PSA.23.1"),
  "query filter matches #tags across library notes",
);

// 3. Large cross-reference pack (320 passages, 600+ xrefs) budgets cleanly & renders below pele's 50k limit
const hugeXrefLines = ['title "Large Cross-Ref Pack"', "v11n eng", "by source:quotingpassages", ""];
for (let ch = 1; ch <= 16; ch++) {
  for (let v = 1; v <= 15; v++) {
    const nextCh = ch < 16 ? ch + 1 : 1;
    hugeXrefLines.push(`@ROM.${ch}.${v}`);
    hugeXrefLines.push(`  xref -> PSA.${ch}.${v}, ISA.${nextCh}.${v} [rel quotes]`);
  }
}
const hugeDoc = parseDocument(hugeXrefLines.join("\n"));
const hugeBudgeted = buildXrefGraph(hugeDoc, {
  provenance: "all",
  focusNodeId: refToNodeId("ROM.8.1"),
  hopScope: "all",
  maxNodes: DEFAULT_GRAPH_MAX_NODES,
  maxEdges: DEFAULT_GRAPH_MAX_EDGES,
});
assert(
  hugeBudgeted.truncated &&
    hugeBudgeted.nodes.length <= DEFAULT_GRAPH_MAX_NODES &&
    hugeBudgeted.edges.length <= DEFAULT_GRAPH_MAX_EDGES &&
    hugeBudgeted.totalScopeNodes > 400 &&
    hugeBudgeted.nodeByRef.has("ROM.8.1"),
  `Large library graph must budget cleanly around focus node (got ${hugeBudgeted.nodes.length}/${hugeBudgeted.totalScopeNodes} nodes)`,
);
const hugeMmd = emitXrefMermaid(hugeBudgeted, { selectedNodeId: refToNodeId("ROM.8.1") });
assert(
  hugeMmd.length <= MAX_MERMAID_CHARS && !hugeMmd.includes("quotingpassages"),
  "Single-source library Mermaid omits repetitive source slug and stays well below pele char limit",
);
const hugeRendered = render(hugeMmd);
assert(hugeRendered.svg.includes("<svg") && hugeRendered.svg.includes(`data-id="${refToNodeId("ROM.8.1")}"`), "Budgeted large library graph renders deterministically in pele");

// 4. Notes-only library fallback (e.g. Tischendorf Notes / YouVersion highlights with 0 xrefs)
const notesOnlySrc = [
  'title "Tischendorf Notes"',
  "v11n eng",
  "by source:spurious",
  "",
  "@MAT.6.13",
  "  note: #textual-criticism",
  "    Doxology omitted in earliest manuscripts.",
  "",
  "@MRK.16.9",
  "  note: #textual-criticism",
  "    Longer ending of Mark.",
].join("\n");
const notesOnlyGraph = buildXrefGraph(parseDocument(notesOnlySrc), {
  provenance: "all",
  focusNodeId: null,
  hopScope: "all",
  includeIsolated: true,
  maxNodes: DEFAULT_GRAPH_MAX_NODES,
});
assert(
  notesOnlyGraph.isAnnotatedFallback &&
    notesOnlyGraph.nodes.length === 2 &&
    notesOnlyGraph.edges.length === 0,
  "includeIsolated surfaces notes-only library passages instead of empty diagram",
);
const notesOnlySvg = render(emitXrefMermaid(notesOnlyGraph)).svg;
assert(
  notesOnlySvg.includes(`data-id="${refToNodeId("MAT.6.13")}"`) &&
    notesOnlySvg.includes(`data-id="${refToNodeId("MRK.16.9")}"`),
  "Notes-only library graph renders clickable passage nodes in pele",
);

// 5. Personal + Library overlay merge (`mergeDocuments`) preserves distinct provenance filtering
const personalStudy = 'by human:dylan\n\n@ROM.8.1\n  mark blue "no condemnation" #grace\n  xref -> GAL.5.1 [rel parallel]\n';
const mergedDoc = mergeDocuments([
  { name: "study.leaf", source: personalStudy },
  { name: "westminster-confession-of-faith.leaf", source: multiBookLibSrc },
]);
const mergedGraph = buildXrefGraph(mergedDoc);
const mergedHumanOnly = buildXrefGraph(mergedDoc, { provenance: "trusted", focusNodeId: null, hopScope: "all" });
const mergedSourceOnly = buildXrefGraph(mergedDoc, { provenance: "source", focusNodeId: null, hopScope: "all" });
assert(
  mergedGraph.edges.length === mergedHumanOnly.edges.length + mergedSourceOnly.edges.length &&
    mergedHumanOnly.edges.length === 1 &&
    mergedSourceOnly.edges.length > 0,
  "Overlaying personal study with imported library keeps human & source provenance cleanly separable",
);
const mergedMmd = emitXrefMermaid(mergedGraph);
assert(
  mergedMmd.includes("westminster-con"),
  `Mixed-provenance graph keeps compact source attribution on library edges (got:\n${mergedMmd})`,
);

// 6. Layer history extraction & clean human labels for library spaces
const layerCommits: SavedCommit[] = [
  {
    id: "c1",
    message: "Import YouVersion v1",
    timestampSec: 1734200000,
    source: personalStudy,
    layers: [{ id: "layer:youversion.leaf", name: "youversion.leaf", source: 'by human:dylan\n@ROM.8.1\n  mark gold\n', enabled: true }],
  },
  {
    id: "c2",
    message: "Personal edit only",
    timestampSec: 1734210000,
    source: `${personalStudy}@PSA.23.1\n  mark gold\n`,
    layers: [{ id: "layer:youversion.leaf", name: "youversion.leaf", source: 'by human:dylan\n@ROM.8.1\n  mark gold\n', enabled: true }],
  },
  {
    id: "c3",
    message: "Re-import YouVersion v2",
    timestampSec: 1734220000,
    source: `${personalStudy}@PSA.23.1\n  mark gold\n`,
    layers: [{ id: "layer:youversion.leaf", name: "youversion.leaf", source: 'by human:dylan\n@ROM.8.1\n  mark gold\n@JHN.3.16\n  mark blue\n', enabled: true }],
  },
];
const yvHist = buildLayerHistoryGraph(
  layerCommits,
  "layer:youversion.leaf",
  "youversion.leaf",
  'by human:dylan\n@ROM.8.1\n  mark gold\n@JHN.3.16\n  mark blue\n',
);
assert(
  yvHist.savedCommitCount === 2 && !yvHist.hasWorkingChanges && yvHist.commits.length === 2,
  `buildLayerHistoryGraph extracts only commits where that layer changed (got ${yvHist.savedCommitCount} commits)`,
);

const mockCatalog: LibraryCatalog = {
  version: 1,
  bucket: "interleaf-library",
  updatedAt: "2026-12-19T00:00:00Z",
  totals: { packs: 2, files: 2, notes: 100, xrefs: 10, chains: 10, rawBytes: 1000, brBytes: 200, gzBytes: 300 },
  packs: [
    {
      id: "westminster_confession_of_faith",
      category: "creeds",
      title: "Westminster Confession of Faith (1647)",
      shortTitle: "Westminster Confession",
      author: "Westminster Assembly",
      by: "source:westminster-confession-of-faith",
      description: "Confession proof-texts",
      license: "Public Domain",
      licenseUrl: null,
      upstreamUrl: "https://example.com",
      kind: "single",
      notes: 100,
      xrefs: 10,
      chains: 10,
      rawBytes: 1000,
      brBytes: 200,
      gzBytes: 300,
      path: "creeds/westminster_confession_of_faith.leaf",
    },
    {
      id: "john-calvin",
      category: "commentaries",
      title: "Calvin's Commentaries",
      shortTitle: "Calvin's Commentaries",
      author: "John Calvin",
      by: "source:john-calvin",
      description: "Commentaries",
      license: "Public Domain",
      licenseUrl: null,
      upstreamUrl: "https://example.com",
      kind: "sharded",
      notes: 100,
      xrefs: 0,
      chains: 0,
      rawBytes: 1000,
      brBytes: 200,
      gzBytes: 300,
      path: "helloao/john-calvin.leaf",
      books: {
        ROM: { path: "helloao/john-calvin/ROM.leaf", notes: 50, xrefs: 0, chains: 0, rawBytes: 500, brBytes: 100, gzBytes: 150, sha256: "abc" },
      },
    },
  ],
};
assert(
  formatSpaceSourceLabel("westminster-confession-of-faith.leaf", mockCatalog) === "Westminster Confession" &&
    formatSpaceSourceLabel("john-calvin-rom.leaf", mockCatalog) === "Calvin's Commentaries · Romans" &&
    formatSourceActorLabel("westminster-confession-of-faith", mockCatalog) === "Westminster Confession",
  "Library space and source actor labels format cleanly from catalog metadata",
);

// 7. Shareable URLs for presets & Open .leaf Library commentaries/creeds
const matchedWcf = resolveLibraryPackForLayer("westminster-confession-of-faith.leaf", mockCatalog);
const matchedCalvinRom = resolveLibraryPackForLayer("john-calvin-rom.leaf", mockCatalog);
const matchedCalvinFull = resolveLibraryPackForLayer("john-calvin.leaf", mockCatalog);
const matchedPrivate = resolveLibraryPackForLayer("youversion.leaf", mockCatalog);
assert(
  matchedWcf?.pack.id === "westminster_confession_of_faith" &&
    matchedWcf.isFull &&
    matchedCalvinRom?.pack.id === "john-calvin" &&
    matchedCalvinRom.bookCode === "ROM" &&
    !matchedCalvinRom.isFull &&
    matchedCalvinFull?.pack.id === "john-calvin" &&
    matchedCalvinFull.isFull &&
    matchedPrivate === null,
  "resolveLibraryPackForLayer distinguishes public Open Library packs/shards from private files",
);

// Preset share link round-trip with filters, focus ref, hop, provenance, edgeKind, query, and direction
const presetUrl = buildGraphShareUrl(
  "https://interleaf.bible",
  {
    target: { kind: "preset", presetId: "romans8-mixed" },
    ref: "ROM.8.1-2",
    hopScope: "1",
    provenance: "ai",
    edgeKind: "xref",
    query: "grace",
    direction: "TB",
  },
  mockCatalog,
);
const parsedPresetUrl = parseGraphShareUrl(new URL(presetUrl).search);
assert(
  parsedPresetUrl.kind === "preset" &&
    parsedPresetUrl.presetId === "romans8-mixed" &&
    parsedPresetUrl.ref === "ROM.8.1-2" &&
    parsedPresetUrl.hopScope === "1" &&
    parsedPresetUrl.provenance === "ai" &&
    parsedPresetUrl.edgeKind === "xref" &&
    parsedPresetUrl.query === "grace" &&
    parsedPresetUrl.direction === "TB",
  `Preset share URL must round-trip losslessly (got ${presetUrl} -> ${JSON.stringify(parsedPresetUrl)})`,
);

// Sharded commentary full-work narrowed to ROM.8 optimizes link to lightweight ROM shard (omits shard=ALL)
const calvinRom8Url = buildGraphShareUrl(
  "https://interleaf.bible",
  {
    target: { kind: "pack", packId: "john-calvin", shard: null },
    bookScope: "ROM",
    chapterScope: "ROM.8",
    ref: "ROM.8.28",
  },
  mockCatalog,
);
assert(
  calvinRom8Url === "https://interleaf.bible/graph?pack=john-calvin&book=ROM&chapter=ROM.8&ref=ROM.8.28",
  `Sharded commentary narrowed to ROM.8 should emit compact fast-shard URL (got ${calvinRom8Url})`,
);
const parsedCalvinRom8 = parseGraphShareUrl(new URL(calvinRom8Url).search);
assert(
  parsedCalvinRom8.kind === "pack" &&
    parsedCalvinRom8.packId === "john-calvin" &&
    parsedCalvinRom8.bookScope === "ROM" &&
    parsedCalvinRom8.chapterScope === "ROM.8" &&
    parsedCalvinRom8.ref === "ROM.8.28",
  "Parsed sharded commentary share URL restores pack, book, chapter, and ref",
);

// Single-book shard filtered to a different target book (e.g. Calvin ROM filtered to ISA) retains shard=ROM&book=ISA
const calvinCrossBookUrl = buildGraphShareUrl(
  "https://interleaf.bible",
  {
    target: { kind: "pack", packId: "john-calvin", shard: "ROM" },
    bookScope: "ISA",
  },
  mockCatalog,
);
const parsedCrossBook = parseGraphShareUrl(new URL(calvinCrossBookUrl).search);
assert(
  parsedCrossBook.packId === "john-calvin" &&
    parsedCrossBook.shard === "ROM" &&
    parsedCrossBook.bookScope === "ISA",
  `Cross-book filter on single-book shard must preserve both shard and target book (got ${calvinCrossBookUrl})`,
);

// Creed share link preserves doctrinal chain name + focused proof-text
const wcfChainUrl = buildGraphShareUrl(
  "https://interleaf.bible",
  {
    target: { kind: "pack", packId: "westminster_confession_of_faith" },
    chainName: "Westminster Confession of Faith 2.3 [1]",
    ref: "MAT.28.19",
  },
  mockCatalog,
);
const parsedWcfChain = parseGraphShareUrl(new URL(wcfChainUrl).search);
assert(
  parsedWcfChain.packId === "westminster_confession_of_faith" &&
    parsedWcfChain.chainName === "Westminster Confession of Faith 2.3 [1]" &&
    parsedWcfChain.ref === "MAT.28.19",
  "Creed doctrinal chain share URL round-trips losslessly",
);

// Reader context handoff (?layer=...&chapter=ROM.8) sets preferredChapter without forcing chapterScope
const readerHandoff = parseGraphShareUrl("?layer=quotingpassages.leaf&chapter=ROM.8");
assert(
  readerHandoff.kind === "layer" &&
    readerHandoff.layerName === "quotingpassages.leaf" &&
    readerHandoff.preferredChapter === "ROM.8" &&
    readerHandoff.chapterScope === null,
  "Reader layer handoff preserves chapter as gentle preferredChapter hint without forcing chapterScope",
);

// 8. Worker Open Graph & <title> rewriting for shared preset & commentary graph links
const repoRoot = path.resolve(import.meta.dir, "..");
setWorkerWasmInstanceForTest(
  new WebAssembly.Module(fs.readFileSync(path.join(repoRoot, "src/core/interleaf_wasm.wasm"))),
);
const indexHtml = fs.readFileSync(path.join(repoRoot, "index.html"), "utf8");
const gzCatalog = Bun.gzipSync(new TextEncoder().encode(JSON.stringify(mockCatalog)));
const mockWorkerEnv = {
  ASSETS: {
    async fetch() {
      return new Response(indexHtml, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    },
  },
  LIBRARY_BUCKET: {
    async get(key: string) {
      if (key !== "catalog.json.gz") return null;
      return {
        size: gzCatalog.byteLength,
        body: new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(gzCatalog);
            ctrl.close();
          },
        }),
      };
    },
    async head() {
      return null;
    },
  },
};

const calvinOgRes = await worker.fetch(
  new Request("https://interleaf.bible/graph?pack=john-calvin&book=ROM&chapter=ROM.8"),
  mockWorkerEnv,
);
const calvinOgHtml = await calvinOgRes.text();
assert(
  calvinOgHtml.includes("<title>Calvin&#39;s Commentaries · Romans 8 — Interleaf Graph</title>") &&
    calvinOgHtml.includes('property="og:title" content="Calvin&#39;s Commentaries · Romans 8 — Interleaf Graph"') &&
    calvinOgHtml.includes('rel="canonical" href="https://interleaf.bible/graph?pack=john-calvin&amp;book=ROM&amp;chapter=ROM.8"'),
  "Worker rewrites <title>, og:title, and canonical URL for shared sharded commentary graph links",
);

const wcfOgRes = await worker.fetch(
  new Request(
    "https://interleaf.bible/graph?pack=westminster_confession_of_faith&chain=Westminster+Confession+of+Faith+2.3+%5B1%5D&ref=MAT.28.19",
  ),
  mockWorkerEnv,
);
const wcfOgHtml = await wcfOgRes.text();
assert(
  wcfOgHtml.includes("<title>Westminster Confession · Westminster Confession of Faith 2.3 [1] — Interleaf Graph</title>") &&
    wcfOgHtml.includes('property="og:description" content="Westminster Confession — Confession proof-texts"'),
  "Worker rewrites creed chain share preview title and catalog description",
);

const presetOgRes = await worker.fetch(
  new Request("https://interleaf.bible/graph?preset=romans8-mixed&ref=ROM.8.1-2&hop=1&dir=TB"),
  mockWorkerEnv,
);
const presetOgHtml = await presetOgRes.text();
assert(
  presetOgHtml.includes("<title>Romans 8 · Human + AI + TSK · Romans 8:1–2 — Interleaf Graph</title>"),
  "Worker rewrites preset share preview title with Rust-formatted human passage label",
);

// 9. Whole-work Rust Atlas builder, Atlas shareable URLs, and Worker /library/graphs/* route
const presetAtlas = buildLeafAtlas(PRESETS[0].source, 900);
const presetAtlas2 = buildLeafAtlas(PRESETS[0].source, 900);
assert(
  JSON.stringify(presetAtlas) === JSON.stringify(presetAtlas2) &&
    presetAtlas.books.nodes.length >= 6 &&
    presetAtlas.chapters.nodes.length >= 6 &&
    presetAtlas.passages.nodes.length >= 8 &&
    presetAtlas.stats.totalLinks >= 8,
  `buildLeafAtlas produces deterministic multi-scale book/chapter/passage atlas (${presetAtlas.books.nodes.length} bk, ${presetAtlas.stats.totalLinks} links)`,
);

const preparedConstellation = prepareAtlasLayer(presetAtlas, "chapters", "constellation");
const preparedRing = prepareAtlasLayer(presetAtlas, "chapters", "ring");
assert(
  preparedConstellation.nodes.length === presetAtlas.chapters.nodes.length &&
    preparedRing.nodes.length === presetAtlas.chapters.nodes.length &&
    preparedRing.nodes.every((nd) => Math.abs(Math.hypot(nd.x, nd.y) - 820) < 2),
  "prepareAtlasLayer produces valid Constellation and canonical Bible Ring coordinates",
);

const fullCalvinAtlasUrl = buildGraphShareUrl(
  "https://interleaf.bible",
  {
    target: { kind: "pack", packId: "john-calvin", shard: null },
    viewMode: "atlas",
    granularity: "chapters",
    atlasLayout: "constellation",
  },
  mockCatalog,
);
assert(
  fullCalvinAtlasUrl === "https://interleaf.bible/graph?pack=john-calvin",
  `Whole-work Atlas share URL omits default shard/view/gran/layout clutter (got ${fullCalvinAtlasUrl})`,
);

const ringAtlasUrl = buildGraphShareUrl(
  "https://interleaf.bible",
  {
    target: { kind: "pack", packId: "john-calvin" },
    viewMode: "atlas",
    granularity: "books",
    atlasLayout: "ring",
    ref: "ROM",
  },
  mockCatalog,
);
const parsedRingAtlasUrl = parseGraphShareUrl(new URL(ringAtlasUrl).search);
assert(
  parsedRingAtlasUrl.packId === "john-calvin" &&
    parsedRingAtlasUrl.granularity === "books" &&
    parsedRingAtlasUrl.atlasLayout === "ring" &&
    parsedRingAtlasUrl.ref === "ROM",
  `Whole-work Atlas URL preserves non-default granularity, layout, and selected ref (${ringAtlasUrl})`,
);

const gzAtlasBytes = Bun.gzipSync(new TextEncoder().encode(JSON.stringify(presetAtlas)));
const graphRouteRes = await worker.fetch(
  new Request("https://interleaf.bible/library/graphs/john-calvin.graph.json", {
    headers: { "Accept-Encoding": "gzip" },
  }),
  {
    ...mockWorkerEnv,
    LIBRARY_BUCKET: {
      async get(key: string) {
        if (key !== "graphs/john-calvin.graph.json.gz") return null;
        return {
          size: gzAtlasBytes.byteLength,
          body: new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(gzAtlasBytes);
              ctrl.close();
            },
          }),
        };
      },
      async head() {
        return null;
      },
    },
  },
);
assert(
  graphRouteRes.status === 200 &&
    (graphRouteRes.headers.get("content-type") ?? "").includes("application/json") &&
    graphRouteRes.headers.get("content-encoding") === "gzip",
  `Worker serves pre-built /library/graphs/<id>.graph.json with compressed JSON headers (status=${graphRouteRes.status})`,
);

// Screen-space Voronoi magnetic hover/click hit test
{
  const makeNode = (idx: number, id: string, x: number, y: number, radius: number): AtlasRenderNode => ({
    idx,
    id,
    label: id,
    shortLabel: id,
    book: "ROM",
    chapterRef: "ROM.8",
    chapterNum: 8,
    testament: "NT",
    order: idx,
    notes: 1,
    marks: 0,
    inDeg: 1,
    outDeg: 1,
    score: 1,
    prov: "h",
    topChild: null,
    cx: x,
    cy: y,
    x,
    y,
    radius,
    ringAngle: 0,
  });
  // scale=0.35, fitScale=0.35 -> visualR(23)=14.26px, visualR(5)=3.1px
  const big = makeNode(0, "ROM", 0, 0, 23);
  const near = makeNode(1, "HAG", 80, 0, 5); // screen x = 80 * 0.35 = 28px
  const far = makeNode(2, "DEU", 400, 0, 5); // screen x = 140px
  const sampleNodes = [big, near, far];
  const bigVisualR = computeAtlasNodeScreenRadius(23, 0.35, 0.35, false);
  assert(bigVisualR > 14, `large hotspot visual radius stays >14px (got ${bigVisualR.toFixed(2)})`);
  // Outer rim of large node (13px from center, still inside 14.26px visual circle) must hit `big`
  assert(
    findClosestAtlasNode(sampleNodes, -13, 0, 0, 0, 0.35, 0.35)?.id === "ROM",
    "cursor on outer rim of large hotspot hits that node",
  );
  // Magnetic halo 18px away from small `far` node (x=140px) snaps to `far`
  assert(
    findClosestAtlasNode(sampleNodes, 158, 0, 0, 0, 0.35, 0.35)?.id === "DEU",
    "cursor within 24px magnetic halo snaps to closest node",
  );
  // Voronoi midpoint between `big` (rim at 14.26px) and `near` (rim at 24.9px):
  // at x=18px -> 3.74px from big rim vs 6.9px from near rim -> picks big; at x=22px -> picks near
  assert(
    findClosestAtlasNode(sampleNodes, 18, 0, 0, 0, 0.35, 0.35)?.id === "ROM",
    "Voronoi proximity favors closer surface on big-node side",
  );
  assert(
    findClosestAtlasNode(sampleNodes, 22, 0, 0, 0, 0.35, 0.35)?.id === "HAG",
    "Voronoi proximity switches smoothly to closest neighbor across bisector",
  );
  // Empty canvas (>24px past any rim) returns null so clicking background deselects
  assert(
    findClosestAtlasNode(sampleNodes, 220, 0, 0, 0, 0.35, 0.35) === null,
    "cursor well outside magnetic capture radius returns null for background deselect",
  );
}

console.log(`ALL GRAPH EXTENSION CHECKS PASSED (${checks} assertions).`);
