import { register, render } from "pele/core";
import flowchart from "pele/diagrams/flowchart";
import gitGraph from "pele/diagrams/gitGraph";
import { buildDiffHunks, styleLeafDiffLine, summarizeDiff } from "../src/core/diff";
import { parseDocument } from "../src/core/parser";
import { PRESETS } from "../src/core/presets";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import {
  computeSemanticLeafDiff,
  hasSemanticLeafChanges,
  safeCanonicalizeDocument,
  summarizeSemanticLeafDiff,
} from "../src/core/workspace";
import {
  buildHistoryGraph,
  buildXrefGraph,
  computeLineDiff,
  emitHistoryMermaid,
  emitXrefJsonCanvas,
  emitXrefMermaid,
  pickDefaultXrefNodeId,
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

console.log(`ALL GRAPH EXTENSION CHECKS PASSED (${checks} assertions).`);
