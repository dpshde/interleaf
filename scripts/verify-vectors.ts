import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { expandRefToVerses, humanRefLabel, parseRef, readerHrefForRef, splitTextWithAtRefs } from "../src/core/bible";
import {
  computeLayersSignature,
  decodeUtf8Base64,
  encodeUtf8Base64,
  fetchRemoteCommitLog,
  fetchRemoteFileAtRef,
  type GitHubSyncConfig,
  makeBlankLeafSource,
  normalizeRepoSlug,
  pullRemoteLayers,
  pullRemoteLeaf,
  pushRemoteLeaf,
  pushRemoteStudyAndLayers,
  sanitizeLayerFilename,
} from "../src/core/github-sync";
import { normalizeQueryClauses } from "../src/core/guide";
import { contentHash } from "../src/core/idb-store";
import {
  syncLocalObsidianFolder,
  type ObsidianEntryHandleLike,
  type ObsidianFileHandleLike,
  type ObsidianFolderHandleLike,
} from "../src/core/obsidian-sync";
import { extractOmniHighlightSpec, splitOmniHighlight } from "../src/core/omniHighlight";
import { mergeLeafForSync } from "../src/core/sync-merge";
import workerHandler from "../worker/index";
import {
  applyAllGuideFixes,
  applyGuideFix,
  applyGuiMarkToSource,
  applyGuiPhraseMarkToSource,
  applyGuiReadToSource,
  applyInlineInputToSource,
  applyTagRules,
  buildGitBundle,
  combineDocumentsToSource,
  completeInlineVerseInput,
  completeQuery,
  completeScript,
  deleteLinesFromSource,
  detectInlineIntent,
  evaluateQuery,
  evaluateRules,
  exportToMarkdown,
  exportToObsidianVault,
  extractChapterScript,
  formatDocument,
  guideDocumentDiagnostics,
  guideInlineInput,
  guideQuery,
  importToLeaf,
  liftShorthandToQuery,
  mergeDocuments,
  orderDocument,
  parseDocument,
  parseQueryParts,
  passageTouchHistory,
  searchStrongsLexicon,
  spliceChapterScript,
  tokenizeInlineInput,
  tokenizeScriptLine,
  updateNoteLinesInSource,
  verifyLineInSource,
} from "../src/core/lang";
import { PRESETS } from "../src/core/presets";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import { demoStudyProvider, hydrateDemoProviderFromDisk } from "../src/demo-provider";

await initInterleafWasm();
await hydrateDemoProviderFromDisk();

const vectors = JSON.parse(fs.readFileSync(new URL("../vectors/v0.1.json", import.meta.url), "utf8"));
let checks = 0;

function assert(cond: unknown, msg: string) {
  checks++;
  if (!cond) throw new Error(`FAIL: ${msg}`);
}

// 1. Ref vectors (10 cases)
for (const r of vectors.refs) {
  const parsed = parseRef(r.input);
  if (r.invalid) {
    assert(parsed === null, `Expected invalid ref for '${r.input}'`);
    continue;
  }
  assert(parsed !== null, `Failed to parse '${r.input}'`);
  assert(parsed!.canonical === r.canonical, `Canonical mismatch for '${r.input}': got ${parsed!.canonical}`);
  assert(humanRefLabel(parsed!.canonical) === r.label, `Label mismatch for '${r.input}': got ${humanRefLabel(parsed!.canonical)}`);
  const expanded = expandRefToVerses(parsed!.canonical);
  if (r.verses) {
    assert(JSON.stringify(expanded) === JSON.stringify(r.verses), `Expanded mismatch for '${r.input}'`);
  }
  if (r.minVerses) {
    assert(expanded.length >= r.minVerses, `Expected >=${r.minVerses} verses for '${r.input}', got ${expanded.length}`);
  }
}

// 2. Document & strict-blame vectors (11 cases)
for (const d of vectors.documents) {
  const doc = parseDocument(d.source);
  const errs = doc.diagnostics.filter((x) => x.severity === "error").map((x) => x.code);
  const warns = doc.diagnostics.filter((x) => x.severity === "warning").map((x) => x.code);
  if (d.expectErrors.length === 0) {
    assert(errs.length === 0, `${d.id}: unexpected errors [${errs.join(",")}]`);
  } else {
    for (const code of d.expectErrors) {
      assert(errs.includes(code), `${d.id}: expected error ${code}, got [${errs.join(",")}]`);
    }
  }
  if (d.expectWarnings) {
    for (const code of d.expectWarnings) {
      assert(warns.includes(code), `${d.id}: expected warning ${code}, got [${warns.join(",")}]`);
    }
  }
  if (d.expectFirstBlame) {
    const b = doc.artifacts[0]?.blame;
    assert(b?.by === d.expectFirstBlame.by, `${d.id}: blame.by mismatch`);
    assert(b?.status === d.expectFirstBlame.status, `${d.id}: blame.status mismatch`);
    assert(b?.verifiedBy === d.expectFirstBlame.verifiedBy, `${d.id}: blame.verifiedBy mismatch`);
  }
  if (d.expectArtifacts !== undefined) {
    assert(doc.artifacts.length === d.expectArtifacts, `${d.id}: expected ${d.expectArtifacts} artifacts, got ${doc.artifacts.length}`);
  }
  if (d.expectInlineRefs) {
    const n = doc.artifacts[0];
    assert(n?.kind === "note" && JSON.stringify(n.inlineRefs) === JSON.stringify(d.expectInlineRefs), `${d.id}: inlineRefs mismatch`);
  }
  if (d.expectFirstRef) {
    const a = doc.artifacts[0];
    assert(a && "ref" in a && a.ref === d.expectFirstRef, `${d.id}: first ref mismatch`);
  }
  if (d.expectChainRel) {
    assert(doc.chains[0]?.rel === d.expectChainRel, `${d.id}: chain rel mismatch`);
  }
  // Idempotent canonical format check
  const f1 = formatDocument(d.source);
  const f2 = formatDocument(f1);
  assert(f1 === f2, `${d.id}: formatDocument not idempotent`);
}

// 3. Query & shorthand vectors (self-contained via vectors.queryFixture)
const baseDoc = parseDocument(vectors.queryFixture);
const baseRules = evaluateRules(baseDoc, "BSB", demoStudyProvider);
for (const q of vectors.queries) {
  if (q.shorthand) {
    const lifted = liftShorthandToQuery(q.shorthand, demoStudyProvider);
    assert(lifted?.query === q.expectLifted, `${q.id}: got ${lifted?.query}`);
    continue;
  }
  if (q.expectClauses) {
    const parts = parseQueryParts(q.query);
    assert(JSON.stringify(parts.clauses) === JSON.stringify(q.expectClauses), `${q.id}: clauses=${JSON.stringify(parts.clauses)}`);
  }
  const res = evaluateQuery(q.query, baseDoc, baseRules, "BSB", demoStudyProvider);
  if (q.expectError) {
    assert(!res.ok, `${q.id}: expected query error, got ok=true (${res.items.length} hits)`);
    continue;
  }
  assert(res.ok, `${q.id}: unexpected error: ${res.error}`);
  if (q.minHits !== undefined) {
    assert(res.items.length >= q.minHits, `${q.id}: expected >=${q.minHits} hits, got ${res.items.length}`);
  }
  if (q.exactHits !== undefined) {
    assert(res.items.length === q.exactHits, `${q.id}: expected exact ${q.exactHits} hits, got ${res.items.length}`);
  }
  if (q.expectFirstRef !== undefined) {
    assert(res.items[0]?.ref === q.expectFirstRef, `${q.id}: first ref=${res.items[0]?.ref}`);
  }
  if (q.expectFirstDate !== undefined) {
    assert(res.items[0]?.date === q.expectFirstDate, `${q.id}: first date=${res.items[0]?.date}`);
  }
  if (q.expectFirstGroupKey !== undefined) {
    assert(res.items[0]?.groupKey === q.expectFirstGroupKey, `${q.id}: first groupKey=${res.items[0]?.groupKey}`);
  }
}

// 4. True 2-way GUI round-trip: toggle/replace mark + delete multi-line note + verify AI
let src = PRESETS[0].source;
src = applyGuiMarkToSource(src, "ROM.8.5", "blue", "human:dylan");
assert(parseDocument(src).artifacts.some((a) => a.kind === "mark" && a.ref === "ROM.8.5" && a.style === "blue"), "mark add");
src = applyGuiMarkToSource(src, "ROM.8.5", "gold", "human:dylan");
const rom85Marks = parseDocument(src).artifacts.filter((a) => a.kind === "mark" && a.ref === "ROM.8.5");
assert(rom85Marks.length === 1 && rom85Marks[0].style === "gold", "mark replace in place (no duplicate)");
src = applyGuiMarkToSource(src, "ROM.8.5", "gold", "human:dylan");
assert(parseDocument(src).artifacts.filter((a) => a.kind === "mark" && a.ref === "ROM.8.5").length === 0, "mark toggle off");

const noteToDelete = parseDocument(src).artifacts.find((a) => a.kind === "note" && a.ref === "ROM.8.1-2")!;
src = deleteLinesFromSource(src, noteToDelete.line, noteToDelete.endLine);
assert(!parseDocument(src).artifacts.some((a) => a.kind === "note" && a.ref === "ROM.8.1-2"), "delete multi-line note");

const aiXref = parseDocument(src).artifacts.find((a) => a.kind === "xref" && a.blame.actorKind === "ai")!;
const verifiedSrc = verifyLineInSource(src, aiXref.line, "human:dylan");
const verifiedArt = parseDocument(verifiedSrc).artifacts.find((a) => a.line === aiXref.line)!;
assert(verifiedArt.blame.by === aiXref.blame.by && verifiedArt.blame.verifiedBy === "human:dylan" && verifiedArt.blame.status === "verified", "verify preserves AI origin");

// 5. Idempotent & compact read-log round-trip + touch history aggregation
let readSrc = "by human:dylan\n@PSA.23\n  read 2025-04-01\n";
readSrc = applyGuiReadToSource(readSrc, "PSA.23", "2026-12-15", null, "human:dylan");
assert(readSrc.includes("read 2025-04-01, 2026-12-15"), "appends date onto single compact read line");
const readSrc2 = applyGuiReadToSource(readSrc, "PSA.23", "2026-12-15", null, "human:dylan");
assert(readSrc2 === readSrc, "read log idempotent for same date");
const touches = passageTouchHistory(parseDocument(readSrc), "PSA.23");
assert(touches.length === 2 && touches[0].date === "2026-12-15", "touch history newest-first");

// 6. In-place note edit + phrase highlight round-trip
let editSrc = PRESETS[0].source;
const origNote = parseDocument(editSrc).artifacts.find((a) => a.kind === "note" && a.ref === "ROM.8.1-2")!;
editSrc = updateNoteLinesInSource(editSrc, origNote.line, origNote.endLine, "Updated insight on union with Christ");
const updatedNote = parseDocument(editSrc).artifacts.find((a) => a.kind === "note" && a.ref === "ROM.8.1-2")!;
assert(updatedNote.kind === "note" && updatedNote.text === "Updated insight on union with Christ" && updatedNote.tags.includes("#justification"), "in-place note edit preserves tags");

editSrc = applyGuiPhraseMarkToSource(editSrc, "ROM.5.2", "pink", "hope of the glory of God", "human:dylan", "BSB");
assert(
  parseDocument(editSrc).artifacts.some(
    (a) => a.kind === "mark" && a.ref === "ROM.5.2" && a.quote === "hope of the glory of God" && a.tr === "BSB",
  ),
  "phrase mark round-trip stamps [tr BSB]",
);

// 7. Multi-file workspace composition + single-file collapse with tags
const layerPersonal = `title "My Study"
v11n eng
by human:dylan
date 2026-12-15

@ROM.8.1
  mark blue "no condemnation" #justification
  note "Forensic acquittal." #justification
`;
const layerTsk = `title "TSK Layer"
v11n eng
by source:tsk

@ROM.8.1
  xref -> ROM.5.1, JHN.3.18 [rel parallel]
`;
const layerAi = `title "AI Drafts"
v11n eng
by ai:claude-sonnet-4

@ROM.8.15
  note "Aramaic Abba echoes Gethsemane." #adoption
`;
const mergedDoc = mergeDocuments([
  { name: "personal.leaf", source: layerPersonal },
  { name: "tsk.leaf", source: layerTsk },
  { name: "ai-drafts.leaf", source: layerAi },
]);
assert(mergedDoc.diagnostics.length === 0, "multi-file merge clean");
assert(mergedDoc.artifacts.length === 5, `merged artifacts count (${mergedDoc.artifacts.length})`);
const qFile = evaluateQuery("artifacts where file = tsk.leaf", mergedDoc, [], "BSB", demoStudyProvider);
assert(qFile.ok && qFile.items.length === 2 && qFile.items[0].sourceFile === "tsk.leaf", "query where file = tsk.leaf");
const qGroupFile = evaluateQuery("artifacts group by file order by file asc", mergedDoc, [], "BSB", demoStudyProvider);
assert(qGroupFile.ok && qGroupFile.items[0].groupKey === "ai-drafts.leaf", "group by file + order by file");

// Single-file collapse preserves provenance and optionally adds filename #tags
const collapsed = combineDocumentsToSource(
  [
    { name: "personal.leaf", source: layerPersonal },
    { name: "tsk.leaf", source: layerTsk },
    { name: "ai-drafts.leaf", source: layerAi },
  ],
  { by: "human:dylan", tagFromFilename: true, dedupe: true },
);
const collapsedDoc = parseDocument(collapsed.source);
assert(collapsedDoc.diagnostics.filter((d) => d.severity === "error").length === 0, "collapsed single file parses with 0 errors");
assert(collapsed.source.includes("[rel parallel, by source:tsk]"), "collapse preserves source:tsk blame");
assert(collapsed.source.includes("[by ai:claude-sonnet-4]"), "collapse preserves ai blame");
assert(collapsed.source.includes("#ai-drafts") && collapsed.source.includes("#personal"), "collapse adds filename tags");
// Deduplication check when merging same file twice
const collapsedTwice = combineDocumentsToSource(
  [
    { name: "personal.leaf", source: layerPersonal },
    { name: "personal.leaf", source: layerPersonal },
  ],
  { dedupe: true },
);
assert(collapsedTwice.skippedDuplicates === 2, `dedupe skipped duplicates (${collapsedTwice.skippedDuplicates})`);

// 8. Importers: Obsidian/Markdown, CSV, YouVersion JSON, Logos text, TSK TSV
const mdInput = `---
tags: [romans, paul]
date: 2026-12-10
---
## Romans 8:1-2 (ESV)
> "no condemnation for those who are in Christ Jesus"
- Answers [[ROM.5.16]] directly #grace
`;
const mdRes = importToLeaf(mdInput, { filename: "romans-notes.md", by: "human:dylan" });
assert(mdRes.format === "markdown", `md format detected (${mdRes.format})`);
assert(mdRes.importedMarks === 1 && mdRes.importedNotes === 1, "md marks & notes imported");
assert(parseDocument(mdRes.source).diagnostics.filter((d) => d.severity === "error").length === 0, "md import valid .leaf");
assert(mdRes.source.includes("[tr ESV]") || mdRes.source.includes("tr ESV"), "md import preserves ESV tr");

const csvInput = `Reference,Color,Highlight,Note,Tags,Translation,Date
"Romans 8:1",Yellow,"no condemnation","Acquittal in Christ","justification, gospel",BSB,2026-12-15
"Isa 52:13-53:12",Blue,"","Fourth Servant Song",servant,ESV,12/14/2026
`;
const csvRes = importToLeaf(csvInput, { filename: "readwise.csv", extraTags: ["#readwise"] });
assert(csvRes.format === "csv" && csvRes.importedMarks === 2 && csvRes.importedNotes === 2, "csv imported marks+notes");
assert(csvRes.source.includes("@ISA.52.13-53.12") && csvRes.source.includes("#readwise"), "csv cross-chapter + extra tag");
assert(parseDocument(csvRes.source).diagnostics.filter((d) => d.severity === "error").length === 0, "csv import valid .leaf");

const yvJson = JSON.stringify({
  highlights: [
    {
      references: ["ROM.8.1", "ROM.8.2"],
      color: "ffd54f",
      version_abbreviation: "ESV",
      created_dt: "2025-09-02T14:22:01Z",
      quote: "There is therefore now no condemnation",
    },
  ],
  notes: [
    {
      human_reference: "Ps 23:1-3",
      content: "Shepherd psalm of rest.",
      created_dt: "2026-01-10T08:00:00Z",
    },
  ],
});
const yvRes = importToLeaf(yvJson, { filename: "youversion-export.json", extraTags: ["#youversion"] });
assert(yvRes.format === "youversion" && yvRes.importedMarks === 1 && yvRes.importedNotes === 1, "youversion json imported");
assert(yvRes.source.includes("@ROM.8.1-2") && yvRes.source.includes("@PSA.23.1-3"), "youversion ref normalization");
assert(parseDocument(yvRes.source).diagnostics.filter((d) => d.severity === "error").length === 0, "youversion import valid .leaf");

const logosTxt = `Bible: Romans 8:15-17
Highlight: Blue
Notebook: Adoption
Created: Dec 15, 2026
Note: Spirit of adoption cries Abba, Father.
`;
const logosRes = importToLeaf(logosTxt, { filename: "logos-export.txt" });
assert(logosRes.format === "logos" && logosRes.importedNotes === 1, "logos text imported");
assert(logosRes.source.includes("@ROM.8.15-17") && logosRes.source.includes("#adoption"), "logos notebook -> #tag");
assert(parseDocument(logosRes.source).diagnostics.filter((d) => d.severity === "error").length === 0, "logos import valid .leaf");

const tskTsv = `From Verse\tTo Verse\tVotes
Gen.1.1\tJhn.1.1-Jhn.1.3\t180
Rom.8.1\tIsa.52.13-Isa.53.12\t42
Rom.8.1\tGen.1.2\t3
`;
const tskRes = importToLeaf(tskTsv, { filename: "cross_references.txt", minVotes: 20 });
assert(tskRes.format === "tsk" && tskRes.importedXrefs === 2 && tskRes.skipped === 1, "tsk votes filter + repeated-book range");
assert(tskRes.source.includes("by source:tsk") && tskRes.source.includes("JHN.1.1-3") && tskRes.source.includes("ISA.52.13-53.12"), "tsk output canonical");
assert(parseDocument(tskRes.source).diagnostics.filter((d) => d.severity === "error").length === 0, "tsk import valid .leaf");

// 8b. route.bible / Selah Vault v2 `.jsonl` event replay + `/v2/bootstrap` JSON
const rbJsonl = [
  JSON.stringify({ "selah-vault": 2, library: "u_test", name: "Dylan's route.bible Library", exportedAt: 1765000099000 }),
  // Out-of-order contiguous highlights (JHN.3.16-18) + removed PSA.23.2 + custom color c-gold
  JSON.stringify({ id: "ev_hl_3", ts: 1765000012000, app: "route.bible", kind: "highlight.set", ref: "JHN.3.18", tags: ["book:JHN"], data: { color: "yellow" } }),
  JSON.stringify({ id: "ev_hl_1", ts: 1765000010000, app: "route.bible", kind: "highlight.set", ref: "JHN.3.16", tags: ["book:JHN"], data: { color: "yellow" } }),
  JSON.stringify({ id: "ev_hl_2", ts: 1765000011000, app: "route.bible", kind: "highlight.set", ref: "JHN.3.17", tags: ["book:JHN"], data: { color: "yellow" } }),
  JSON.stringify({ id: "ev_hl_4", ts: 1765000015000, app: "route.bible", kind: "highlight.set", ref: "PSA.23.1", tags: ["book:PSA"], data: { color: "yellow" } }),
  JSON.stringify({ id: "ev_hl_5", ts: 1765000016000, app: "route.bible", kind: "highlight.set", ref: "PSA.23.2", tags: ["book:PSA"], data: { color: "yellow" } }),
  JSON.stringify({ id: "ev_hl_6", ts: 1765000018000, app: "route.bible", kind: "highlight.removed", ref: "PSA.23.2", data: {} }),
  JSON.stringify({ id: "ev_col_1", ts: 1765000019000, app: "route.bible", kind: "color.set", ref: null, data: { id: "c-gold", name: "Gold", hex: "#d4af37" } }),
  JSON.stringify({ id: "ev_hl_7", ts: 1765000020000, app: "route.bible", kind: "highlight.set", ref: "JUD.1.24", data: { color: "c-gold" } }),
  // Saved passage without highlight -> underline #saved
  JSON.stringify({ id: "ev_ps_1", ts: 1765000021000, app: "route.bible", kind: "passage.saved", ref: "ROM.8.28", data: {} }),
  // Outliner note blocks with rank ordering + deleted draft block
  JSON.stringify({ id: "ev_n_1", ts: 1765000030000, app: "route.bible", kind: "note.block.set", ref: "JHN.3.16", data: { id: "b_root", outlineId: "JHN.3.16", parentId: null, rank: "V", text: "God so loved the world" } }),
  JSON.stringify({ id: "ev_n_2", ts: 1765000031000, app: "route.bible", kind: "note.block.set", ref: "JHN.3.16", data: { id: "b_c2", outlineId: "JHN.3.16", parentId: "b_root", rank: "k", text: "Gave his one and only Son", apps: { bullet: false } } }),
  JSON.stringify({ id: "ev_n_3", ts: 1765000032000, app: "route.bible", kind: "note.block.set", ref: "JHN.3.16", data: { id: "b_c1", outlineId: "JHN.3.16", parentId: "b_root", rank: "F", text: "Covenant love, not sentiment #grace" } }),
  JSON.stringify({ id: "ev_n_4", ts: 1765000033000, app: "route.bible", kind: "note.block.set", ref: "JHN.3.16", data: { id: "b_tmp", outlineId: "JHN.3.16", parentId: null, rank: "z", text: "Temporary draft" } }),
  JSON.stringify({ id: "ev_n_5", ts: 1765000034000, app: "route.bible", kind: "note.block.deleted", ref: "JHN.3.16", data: { id: "b_tmp" } }),
  // Reading schedule plan + startDate + completed day 2 (day 1 unchecked)
  JSON.stringify({ id: "ev_sp_1", ts: 1765000001000, app: "route.bible", kind: "schedule.plan.set", ref: null, data: { id: "church-2026", name: "Church 2026", readings: [{ day: 1, reading: "Genesis 1-3" }, { day: 2, reading: "Genesis 4-7" }] } }),
  JSON.stringify({ id: "ev_sp_2", ts: 1765000002000, app: "route.bible", kind: "schedule.prefs.set", ref: null, data: { activePlanId: "church-2026", startDate: "2026-01-01" } }),
  JSON.stringify({ id: "ev_sp_3", ts: 1765000003000, app: "route.bible", kind: "schedule.day.set", ref: null, data: { planId: "church-2026", date: "2026-01-01", done: true } }),
  JSON.stringify({ id: "ev_sp_4", ts: 1765000004000, app: "route.bible", kind: "schedule.day.set", ref: null, data: { planId: "church-2026", date: "2026-01-02", done: true } }),
  JSON.stringify({ id: "ev_sp_5", ts: 1765000005000, app: "route.bible", kind: "schedule.day.set", ref: null, data: { planId: "church-2026", date: "2026-01-01", done: false } }),
].join("\n");

const rbRes = importToLeaf(rbJsonl, { filename: "route-bible-vault-2026-12-15.jsonl" });
assert(rbRes.format === "route-bible", `route-bible format detected (${rbRes.format})`);
assert(rbRes.source.includes('title "Dylan\'s route.bible Library"'), "route-bible library title preserved");
assert(rbRes.source.includes("@JHN.3.16-18"), "contiguous route.bible highlights merged into JHN.3.16-18");
assert(rbRes.source.includes("@PSA.23.1") && !rbRes.source.includes("@PSA.23.2"), "removed PSA.23.2 highlight dropped");
assert(rbRes.source.includes("@JUD.1.24") && rbRes.source.includes("mark gold"), "custom c-gold color resolved to gold");
assert(rbRes.source.includes("@ROM.8.28") && rbRes.source.includes("#saved"), "saved passage preserved with #saved");
assert(rbRes.source.includes("Covenant love, not sentiment") && !rbRes.source.includes("Temporary draft"), "note block tree replayed and deleted block excluded");
assert(rbRes.source.indexOf("Covenant love") < rbRes.source.indexOf("Gave his one"), "note children ordered by rank F < k");
assert(rbRes.source.includes("@GEN.4-7") && rbRes.source.includes('read 2026-01-02 [plan "Church 2026"]'), "completed schedule day mapped to read entry");
assert(!rbRes.source.includes("@GEN.1-3"), "unchecked schedule day excluded");
assert(parseDocument(rbRes.source).diagnostics.filter((d) => d.severity === "error").length === 0, "route-bible import valid .leaf");

// 9. Zero-dependency Git v2 bundle export verified against real `git clone` & `git fsck --full`
const bundle = await buildGitBundle([
  {
    message: "Initial study commit",
    timestampSec: 1797379200,
    authorName: "dylan",
    authorEmail: "dylan@interleaf.local",
    files: [{ path: "study.leaf", content: layerPersonal }],
  },
  {
    message: "Add TSK overlay layer",
    timestampSec: 1797382800,
    authorName: "dylan",
    authorEmail: "dylan@interleaf.local",
    files: [
      { path: "study.leaf", content: layerPersonal },
      { path: "tsk.leaf", content: layerTsk },
    ],
  },
]);
assert(bundle.commitCount === 2 && /^[0-9a-f]{40}$/.test(bundle.headSha), "git bundle metadata valid");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-git-bundle-"));
try {
  const bundlePath = path.join(tmpDir, "study.bundle");
  const cloneDir = path.join(tmpDir, "cloned");
  fs.writeFileSync(bundlePath, bundle.bytes);
  execFileSync("git", ["clone", "--quiet", bundlePath, cloneDir]);
  execFileSync("git", ["-C", cloneDir, "fsck", "--full"], { stdio: "pipe" });
  const logOut = execFileSync("git", ["-C", cloneDir, "log", "--format=%s"], { encoding: "utf8" }).trim();
  assert(logOut === "Add TSK overlay layer\nInitial study commit", `git log mismatch: ${logOut}`);
  assert(fs.readFileSync(path.join(cloneDir, "study.leaf"), "utf8") === layerPersonal, "cloned study.leaf exact match");
  assert(fs.readFileSync(path.join(cloneDir, "tsk.leaf"), "utf8") === layerTsk, "cloned tsk.leaf exact match");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

// 10. Auto-ordering modes (recent, canonical, chronological)
const unorderedSrc = `title "Order Test"
v11n eng
by human:dylan

@ROM.8.1
  note "Added in March" [date 2026-03-01]

@GEN.1.1
  note "Added in Jan" [date 2026-01-10]
  note "Revisited in April" [date 2026-04-02]

@PSA.23.1
  note "Added in Feb" [date 2026-02-05]

@EXO.1.1
  note "Undated"
`;
const ordCanon = orderDocument(unorderedSrc, "canonical");
assert(
  ordCanon.indexOf("@GEN.1.1") < ordCanon.indexOf("@EXO.1.1") &&
    ordCanon.indexOf("@EXO.1.1") < ordCanon.indexOf("@PSA.23.1") &&
    ordCanon.indexOf("@PSA.23.1") < ordCanon.indexOf("@ROM.8.1"),
  "canonical order: GEN < EXO < PSA < ROM",
);
const ordChrono = orderDocument(unorderedSrc, "chronological");
assert(
  ordChrono.indexOf("@GEN.1.1") < ordChrono.indexOf("@PSA.23.1") &&
    ordChrono.indexOf("@PSA.23.1") < ordChrono.indexOf("@ROM.8.1") &&
    ordChrono.indexOf("@ROM.8.1") < ordChrono.indexOf("@EXO.1.1"),
  "chronological order: Jan < Feb < Mar < undated",
);
const ordRecent = orderDocument(unorderedSrc, "recent");
assert(
  ordRecent.indexOf("@EXO.1.1") < ordRecent.indexOf("@PSA.23.1") &&
    ordRecent.indexOf("@PSA.23.1") < ordRecent.indexOf("@ROM.8.1") &&
    ordRecent.indexOf("@ROM.8.1") < ordRecent.indexOf("@GEN.1.1"),
  "recent order: undated < Feb < Mar < Apr (most recent at bottom)",
);
assert(
  ordRecent === orderDocument(ordRecent, "recent"),
  "recent order is idempotent",
);

// 11. Deterministic auto-tag rules on notes & highlights
const tagRuleSrc = `by human:dylan
@ROM.8.1
  mark blue "no condemnation"
  note "Forensic acquittal and covenant union with Christ."
@ROM.8.15
  note "Cry of adoption: Abba, Father."
rule "Tag covenant notes"
  where kind = note and text ~ /covenant/i
  tag #covenant #gospel
rule "Tag Romans 8 highlights"
  where kind = mark and ref in ROM.8
  tag #romans-8
`;
const rawTagDoc = parseDocument(tagRuleSrc);
assert(rawTagDoc.diagnostics.length === 0, "tag rule doc parses cleanly");
assert(rawTagDoc.rules.length === 2 && rawTagDoc.rules[0].style === null, "tag-only rule has style=null");
assert(evaluateRules(rawTagDoc, "BSB", demoStudyProvider).length === 0, "tag-only rule emits no floating marks");
const taggedDoc = applyTagRules(rawTagDoc, "BSB", demoStudyProvider);
const n1 = taggedDoc.artifacts.find((a) => a.kind === "note" && a.ref === "ROM.8.1")!;
const n2 = taggedDoc.artifacts.find((a) => a.kind === "note" && a.ref === "ROM.8.15")!;
const m1 = taggedDoc.artifacts.find((a) => a.kind === "mark" && a.ref === "ROM.8.1")!;
assert(
  n1.kind === "note" &&
    n1.tags.includes("#covenant") &&
    n1.tags.includes("#gospel") &&
    (n1.computedTags?.includes("#covenant") ?? false),
  "auto-tag rule tags matching note and tracks computedTags",
);
assert(n2.kind === "note" && !n2.tags.includes("#covenant"), "auto-tag rule does not tag non-matching note");
assert(m1.kind === "mark" && m1.tags.includes("#romans-8"), "auto-tag rule tags matching mark");
const qAuto = evaluateQuery("notes where tag = #covenant", rawTagDoc, [], "BSB", demoStudyProvider);
assert(qAuto.ok && qAuto.items.length === 1 && qAuto.items[0].ref === "ROM.8.1", "evaluateQuery evaluates tag rules automatically");
// Formatting & combining never bake computed tags back into source lines
const reorderedTag = orderDocument(tagRuleSrc, "canonical");
assert(reorderedTag.includes("  tag #covenant #gospel"), "orderDocument preserves rule tag lines");
assert(!reorderedTag.includes('note "Forensic acquittal and covenant union with Christ." #covenant'), "derived tags are not baked into authored note lines");

// 12. Strong's rules on notes + diacritic-insensitive Strong's autosuggest search
const strongsNoteRuleSrc = `by human:dylan
@ROM.8.1-2
  note "Life in the Spirit replaces condemnation."
@GEN.1.1
  note "Creation opening."
rule "Auto-tag Pneuma notes"
  where kind = note and strongs = G4151
  tag #pneuma
`;
const strongsTagged = applyTagRules(parseDocument(strongsNoteRuleSrc), "BSB", demoStudyProvider);
const sn1 = strongsTagged.artifacts.find((a) => a.kind === "note" && a.ref === "ROM.8.1-2")!;
const sn2 = strongsTagged.artifacts.find((a) => a.kind === "note" && a.ref === "GEN.1.1")!;
assert(sn1.kind === "note" && sn1.tags.includes("#pneuma"), "Strong's auto-tag rule matches note via verse range G4151");
assert(sn2.kind === "note" && !sn2.tags.includes("#pneuma"), "Strong's auto-tag rule skips unrelated note");

const spiritHits = searchStrongsLexicon("spirit", demoStudyProvider);
assert(spiritHits.some((s) => s.code === "G4151") && spiritHits.some((s) => s.code === "H7307"), "searchStrongsLexicon('spirit') finds both Greek G4151 and Hebrew H7307");
assert(searchStrongsLexicon("agape", demoStudyProvider)[0]?.code === "G26", "diacritic-insensitive 'agape' matches G26 agapē");
assert(searchStrongsLexicon("mercy", demoStudyProvider)[0]?.code === "H2617", "English gloss 'mercy' matches H2617 chesed");
const qComp = completeQuery("verses where strongs in (G4151, spirit", "verses where strongs in (G4151, spirit".length, demoStudyProvider);
assert(qComp.some((c) => c.insertText === "H7307"), "completeQuery suggests Strong's codes inside `strongs in (...)` by English word");
const sComp = completeScript('by human:dylan\nrule "Love"\n  where strongs = agap', 'by human:dylan\nrule "Love"\n  where strongs = agap'.length, "BSB", demoStudyProvider);
assert(sComp[0]?.insertText === "G26", "completeScript suggests Strong's code G26 when typing 'agap'");
assert(demoStudyProvider.strongsLexicon.length > 10000, "full 66-book Strong's lexicon loaded (>10,000 entries)");
const h4428 = demoStudyProvider.lookupStrongs("H4428");
const h4427 = demoStudyProvider.lookupStrongs("H4427");
assert(
  h4428 !== undefined &&
    h4428.definition === "A king" &&
    h4428.derivation?.includes("H4427") === true &&
    h4427 !== undefined &&
    Boolean(h4427.definition?.toLowerCase().includes("reign")),
  "full Strong's lexicon carries definitions, derivations, and resolved root entries (H4428 -> H4427)",
);
const g4151 = demoStudyProvider.lookupStrongs("G4151");
assert(
  g4151 !== undefined && Boolean(g4151.definition?.toLowerCase().includes("breath")),
  "Greek Strong's lexicon entries carry full definitions (G4151)",
);
assert(searchStrongsLexicon("nachum", demoStudyProvider)[0]?.code === "H5151", "searchStrongsLexicon('nachum') finds H5151 Nachūm (Nahum)");
assert(searchStrongsLexicon("nacham", demoStudyProvider)[0]?.code === "H5162", "searchStrongsLexicon('nacham') finds H5162 nācham (comfort)");
const nachumFixed = normalizeQueryClauses("verses where strongs = nachum", demoStudyProvider);
assert(nachumFixed?.query === "verses where strongs = H5151", "normalizeQueryClauses rewrites `strongs = nachum` to `strongs = H5151`");
const nachumEval = evaluateQuery("verses where strongs = H5151", strongsTagged, [], "BSB", demoStudyProvider);
assert(nachumEval.ok && nachumEval.items.some((it) => it.ref === "NAM.1.1"), "verses where strongs = H5151 matches NAM.1.1");
const nachamEval = evaluateQuery("verses where strongs = H5162", strongsTagged, [], "BSB", demoStudyProvider);
assert(nachamEval.ok && nachamEval.items.length >= 90, `verses where strongs = H5162 matches >=90 OT verses (got ${nachamEval.items.length})`);

// 12b. Deuterocanonical USFM 3.0 codes under canonical v11n eng + E007 on unsupported v11n
assert(evaluateQuery("chapters", strongsTagged, [], "BSB", demoStudyProvider).items.length === 1189, "v11n eng unfiltered chapters stays 1,189");
assert(evaluateQuery("chapters where ref in WIS", strongsTagged, [], "BSB", demoStudyProvider).items.length === 19, "chapters where ref in WIS returns 19 chapters");
assert(evaluateQuery("chapters where ref in DC", strongsTagged, [], "BSB", demoStudyProvider).items.length === 217, "chapters where ref in DC returns 217 deuterocanonical chapters");
const dcDoc = parseDocument("v11n eng\nby human:dylan\n@WIS.2.23\n  note \"Created for incorruption.\" #wisdom\n@1MA.2.50\n  read 2026-12-16\n@S3Y.1.29\n  mark gold\n@PS2.1.1\n  note \"Psalm 151.\"\n");
assert(dcDoc.diagnostics.length === 0, "v11n eng document with WIS/1MA/S3Y/PS2 parses cleanly");
assert(evaluateQuery("notes where ref in DC", dcDoc, [], "BSB", demoStudyProvider).items.length === 2, "notes where ref in DC matches WIS.2.23 and PS2.1.1");
assert(evaluateQuery("notes where ref in Deuterocanon", dcDoc, [], "BSB", demoStudyProvider).items.length === 2, "notes where ref in Deuterocanon matches WIS.2.23 and PS2.1.1");
for (const badV11n of ["v11n cath\nby human:dylan\n", "v11n org\nby human:dylan\n", "v11n lxx\nby human:dylan\n"]) {
  const badDoc = parseDocument(badV11n);
  assert(badDoc.diagnostics.some((d) => d.code === "E007"), `unsupported ${badV11n.split("\n")[0]} must fail E007`);
}

// 13. Chapter-scoped script slice/splice round-trips & @Ref linkification
const preset0 = PRESETS[0].source;
const rom8Slice = extractChapterScript(preset0, "ROM.8");
assert(rom8Slice.blockCount === 4, "extractChapterScript extracts all 4 ROM.8 blocks");
assert(
  rom8Slice.text.includes("@ROM.8.1-2") &&
    !rom8Slice.text.includes("@PSA.51.1") &&
    !/^chain /m.test(rom8Slice.text) &&
    !/^rule /m.test(rom8Slice.text),
  "extractChapterScript isolates current chapter without header/other chapters/chains/rules",
);
const fullLines0 = preset0.replace(/\r\n/g, "\n").split("\n");
const sliceLines0 = rom8Slice.text.split("\n");
assert(
  rom8Slice.lineMap.length === sliceLines0.length &&
    rom8Slice.lineMap.every((orig, idx) => orig === null || fullLines0[orig - 1] === sliceLines0[idx]),
  "extractChapterScript lineMap maps every non-separator line back to exact full-file line",
);

const isa52Slice = extractChapterScript(preset0, "ISA.52");
const isa53Slice = extractChapterScript(preset0, "ISA.53");
assert(
  isa52Slice.text.includes("@ISA.52.13-53.12") && isa53Slice.text.includes("@ISA.52.13-53.12"),
  "extractChapterScript matches cross-chapter pericopes on both start and end chapters",
);

const splicedRom8 = spliceChapterScript(
  preset0,
  "ROM.8",
  `${rom8Slice.text}\n\n@ROM.8.38-39\n  mark gold "neither death nor life" #assurance`,
);
assert(
  splicedRom8.includes("@ROM.8.38-39") &&
    splicedRom8.includes("@PSA.51.1") &&
    splicedRom8.includes('title "Romans 8') &&
    splicedRom8.includes('chain "Seed of the Woman"') &&
    splicedRom8.includes('rule "Spirit (G4151) in Romans 8"') &&
    parseDocument(splicedRom8).diagnostics.every((d) => d.severity !== "error"),
  "spliceChapterScript adds new chapter block while preserving header, other chapters, chains & rules",
);

const emptyGen1 = extractChapterScript(preset0, "GEN.1");
assert(emptyGen1.text === "" && emptyGen1.blockCount === 0, "extractChapterScript returns empty slice for unannotated chapter");
const splicedGen1 = spliceChapterScript(preset0, "GEN.1", '@GEN.1.1\n  note "In the beginning."');
assert(
  extractChapterScript(splicedGen1, "GEN.1").text.includes("@GEN.1.1") &&
    splicedGen1.includes("@ROM.8.1-2") &&
    splicedGen1.includes('rule "Spirit (G4151) in Romans 8"'),
  "spliceChapterScript inserts into previously empty chapter without disturbing rest of file",
);

const clearedRom8 = spliceChapterScript(preset0, "ROM.8", "");
assert(
  !clearedRom8.includes("@ROM.8.1-2") &&
    clearedRom8.includes("@ROM\n") &&
    clearedRom8.includes("@PSA.51.1") &&
    clearedRom8.includes('title "Romans 8'),
  "spliceChapterScript clearing current chapter preserves book block, header, and other chapters",
);

const atRefSegs = splitTextWithAtRefs(
  "See @ROM.8.1, @ISA.52.13-53.12, @ROM.5-8, @ROM, @Romans 8:1-2, @Ps 51:1-4, @Song of Solomon 2:1, and @1 Cor 13:4-7 (not study@interleaf.local or @is)",
);
const linkedRefs = atRefSegs.filter((s) => s.kind === "at-ref").map((s) => s.canonical);
assert(
  linkedRefs.join(",") === "ROM.8.1,ISA.52.13-53.12,ROM.5-8,ROM,ROM.8.1-2,PSA.51.1-4,SNG.2.1,1CO.13.4-7",
  "splitTextWithAtRefs links canonical, range, book, and spaced human @Refs while ignoring emails & lowercase prose",
);
assert(readerHrefForRef("@ROM.8.1-2") === "/?ref=ROM.8.1-2", "readerHrefForRef formats canonical reader deep-link");
assert(
  tokenizeScriptLine("@ROM.5-8").some((t) => t.kind === "anchor" && t.text === "@ROM.5-8"),
  "tokenizeScriptLine shares AT_REF_PATTERN and highlights chapter-range anchors",
);
const inlineAtToks = tokenizeInlineInput("Compare @Romans 8:1-2 and @GEN.1.1 with user@rom.com or @dylan");
assert(
  inlineAtToks.filter((t) => t.kind === "anchor").map((t) => t.text).join(",") === "@Romans 8:1-2,@GEN.1.1",
  "tokenizeInlineInput highlights valid @Refs in plain notes and ignores emails/@mentions",
);
const withLeadingComment = spliceChapterScript(preset0, "ROM.8", `# Chapter 8 notes\n${rom8Slice.text}`);
assert(
  extractChapterScript(withLeadingComment, "ROM.8").text.startsWith("# Chapter 8 notes\n@ROM.8"),
  "leading # comment attached above an @Ref survives chapter extract/splice round-trip",
);

// 14. Gentle syntax guidance, 1-click repairs, forgiving Selection Dock & query coach
// First verify cascade suppression: broken anchor does NOT flood child lines with E010 errors
const brokenAnchorDraft = `by human:dylan
@ROM.13.15
  mark gold
  note "Great verse"
`;
const brokenAnchorGuided = guideDocumentDiagnostics(
  brokenAnchorDraft,
  parseDocument(brokenAnchorDraft).diagnostics,
  { currentChapter: "ROM.13", todayIso: "2026-12-16" },
);
assert(
  brokenAnchorGuided.length === 1 && brokenAnchorGuided[0].code === "E004",
  `broken anchor suppresses cascading E010 child notices (got ${brokenAnchorGuided.map((g) => g.code).join(",")})`,
);

const messyDraft = `by dylan
@ROM.8.1
  mark yellow "no condemnation" justification
  xref Rom 5:1
  God's grace removes condemnation #gospel
  - First point about union with Christ
  - Second point about life in the Spirit
  read today

Romans 8:2
  mark blue

@ROM.13.15
  note Unquoted thought about love

@Romns 8:28
  mark gold

rule "Spirit"
  where stongs = G4151
  mark gold
`;
const messyDoc = parseDocument(messyDraft);
const messyGuided = guideDocumentDiagnostics(messyDraft, messyDoc.diagnostics, {
  currentChapter: "ROM.8",
  todayIso: "2026-12-16",
});
assert(
  messyDoc.artifacts.some(
    (a) =>
      a.kind === "note" &&
      a.ref === "ROM.8.1" &&
      a.text.includes("First point about union with Christ") &&
      a.text.includes("Second point about life in the Spirit"),
  ) &&
    formatDocument(messyDraft).includes(
      "  note:\n    - First point about union with Christ\n    - Second point about life in the Spirit\n",
    ),
  "contiguous bare bullets auto-parse into a note artifact and format into canonical note: syntax",
);
assert(
  messyGuided.some((g) => g.code === "E009" && g.fixes[0]?.label === "Add @ → @ROM.8.2"),
  "unprefixed 'Romans 8:2' suggests adding '@'",
);
assert(
  messyGuided.some((g) => g.code === "E004" && g.fixes[0]?.label === "Use @ROM.13.14"),
  "out-of-bounds verse suggests clamping to Romans 13's max verse (14)",
);
assert(
  messyGuided.some((g) => g.code === "E004" && g.fixes[0]?.label === "Use @ROM.8.28"),
  "fuzzy book typo '@Romns 8:28' suggests '@ROM.8.28'",
);
assert(
  messyGuided.some((g) => g.code === "E016" && g.fixes[0]?.label === "Use strongs"),
  "where field typo 'stongs' suggests 'strongs'",
);

// Apply all suggestions cleanly (up to 3 converging passes, matching ApplyAllGuideFixes in UI)
let repairedDraft = messyDraft;
for (let pass = 0; pass < 3; pass++) {
  const passGuided = guideDocumentDiagnostics(repairedDraft, parseDocument(repairedDraft).diagnostics, {
    currentChapter: "ROM.8",
    todayIso: "2026-12-16",
  });
  const next = applyAllGuideFixes(repairedDraft, passGuided, formatDocument);
  if (next === repairedDraft) break;
  repairedDraft = next;
}
const repairedDoc = parseDocument(repairedDraft);
assert(
  repairedDoc.diagnostics.filter((d) => d.severity === "error").length === 0,
  `applyAllGuideFixes repaired messy draft to 0 errors (remaining: ${repairedDoc.diagnostics.map((d) => `${d.code}:${d.message}`).join("; ")})`,
);
assert(
  repairedDraft.includes("by human:dylan") &&
    repairedDraft.includes("@ROM.8.1") &&
    repairedDraft.includes("@ROM.8.2") &&
    repairedDraft.includes('mark gold "no condemnation" #justification') &&
    repairedDraft.includes("xref -> ROM.5.1") &&
    repairedDraft.includes("read 2026-12-16") &&
    repairedDraft.includes("@ROM.13.14") &&
    repairedDraft.includes("@ROM.8.28") &&
    repairedDraft.includes("where strongs = G4151"),
  "repaired draft contains clean canonical syntax across all repaired lines",
);

// Mid-typing awareness: actively typing `  mark` stays in gentle `typing` tone
const typingSrc = "by human:dylan\n@ROM.8.1\n  mark\n";
const typingGuided = guideDocumentDiagnostics(typingSrc, parseDocument(typingSrc).diagnostics, {
  activeLine: 3,
  todayIso: "2026-12-16",
});
assert(typingGuided.length === 1 && typingGuided[0].tone === "typing", "mid-typing 'mark' stays calm typing guide");
const singleFixed = applyGuideFix(typingSrc, typingGuided[0].fixes[0], formatDocument);
assert(
  parseDocument(singleFixed).diagnostics.filter((d) => d.severity === "error").length === 0,
  "applying typing guide quick-insert produces valid .leaf",
);

// Forgiving Selection Dock: natural prose & casual syntax never produce errors
assert(detectInlineIntent("Mark of a true believer is peace") === "note", "prose starting with 'Mark' stays a note");
assert(detectInlineIntent("Read this aloud in small group") === "note", "prose starting with 'Read' stays a note");
assert(detectInlineIntent('mark yellow "no condemnation"') === "mark", "casual color alias detected as mark");
assert(
  guideInlineInput('mark yellow "no condemnation"')?.preview === 'mark gold "no condemnation"',
  "guideInlineInput previews canonical mark style",
);
let dockSrc = "by human:dylan\n\n@ROM.8.1\n  mark blue\n";
dockSrc = applyInlineInputToSource(dockSrc, "ROM.8.1", "Mark of a true believer is peace #spirit", "human:dylan");
dockSrc = applyInlineInputToSource(dockSrc, "ROM.8.1", "Read this aloud on Sunday", "human:dylan");
dockSrc = applyInlineInputToSource(dockSrc, "ROM.8.1", "note Paul shifts from defeat to freedom #gospel", "human:dylan");
dockSrc = applyInlineInputToSource(dockSrc, "ROM.8.1", 'mark yellow "no condemnation', "human:dylan");
dockSrc = applyInlineInputToSource(dockSrc, "ROM.8.1", "xref Rom 5:1", "human:dylan");
dockSrc = applyInlineInputToSource(dockSrc, "ROM.8.1", "read today", "human:dylan");
const dockDoc = parseDocument(dockSrc);
assert(
  dockDoc.diagnostics.filter((d) => d.severity === "error").length === 0,
  `forgiving Selection Dock inputs always emit 0 errors (got: ${dockDoc.diagnostics.map((d) => d.code).join(",")})`,
);
assert(
  dockDoc.artifacts.filter((a) => a.kind === "note").length === 3 &&
    dockDoc.artifacts.some((a) => a.kind === "mark" && a.style === "gold" && a.quote === "no condemnation") &&
    dockDoc.artifacts.some((a) => a.kind === "xref" && a.to === "ROM.5.1") &&
    dockDoc.artifacts.some((a) => a.kind === "read"),
  "forgiving Selection Dock creates valid notes, marks, xrefs, and reads",
);

// Gentle Omnibox Query Coach
const qTyping = guideQuery("notes where", "Expected filter expression after 'where'.", demoStudyProvider, {
  tags: ["#justification"],
});
assert(qTyping.tone === "typing" && qTyping.chips.length >= 3, "partial 'notes where' shows typing guide with starter chips");
for (const [badQ, expectChip] of [
  ["notes romans 8", "notes where ref in ROM.8"],
  ["verses where stongs = G4151", "verses where strongs = G4151"],
  ["verses where ref ~ ROM", "verses where ref in ROM"],
  ["verses where has notes", "verses where has note"],
  ["verses where has = notes", "verses where has note"],
  ["chapters where has not read", "chapters where has no read"],
  ['reads where date ~ "2026"', "reads where date = 2026-*"],
  ["marks where style = yellow", "marks where style = gold"],
  ["notes where author = human:dylan", "notes where by = human:dylan"],
] as const) {
  const errRes = evaluateQuery(badQ, baseDoc, baseRules, "BSB", demoStudyProvider);
  assert(!errRes.ok, `query '${badQ}' fails strict validation`);
  const gq = guideQuery(badQ, errRes.error ?? "", demoStudyProvider);
  assert(
    gq.chips.some((c) => c.query === expectChip),
    `guideQuery('${badQ}') suggests '${expectChip}' (got: ${gq.chips.map((c) => c.query).join(", ")})`,
  );
  const fixedRes = evaluateQuery(expectChip, baseDoc, baseRules, "BSB", demoStudyProvider);
  assert(fixedRes.ok, `suggested query '${expectChip}' evaluates cleanly`);
}
// Unquoted human multi-token refs & arrows now succeed natively!
const nativeArrow = evaluateQuery("xrefs where rom 8 -> isa 53", baseDoc, baseRules, "BSB", demoStudyProvider);
assert(nativeArrow.ok && nativeArrow.items.length === 1, "xrefs where rom 8 -> isa 53 works natively");
const nativeContains = evaluateQuery('ref in Rom 8 contains "condemnation"', baseDoc, baseRules, "BSB", demoStudyProvider);
assert(
  nativeContains.ok && nativeContains.target === "verses" && nativeContains.items.length >= 1,
  `targetless 'ref in Rom 8 contains "condemnation"' evaluates directly as verses query`,
);
const wordVsSubstr = evaluateQuery('verses where ref in ROM.8 and word = "sin"', baseDoc, baseRules, "BSB", demoStudyProvider);
const substrSin = evaluateQuery('verses where ref in ROM.8 contains "sin"', baseDoc, baseRules, "BSB", demoStudyProvider);
assert(
  wordVsSubstr.ok && substrSin.ok && wordVsSubstr.items.length >= 1 && wordVsSubstr.items.length <= substrSin.items.length,
  "whole-word `word = \"sin\"` matches cleanly without substring false positives",
);
const paulineNotes = evaluateQuery('notes where section = "Pauline Epistles"', baseDoc, baseRules, "BSB", demoStudyProvider);
assert(paulineNotes.ok && paulineNotes.items.length >= 4, "section = \"Pauline Epistles\" matches Romans notes");
const untaggedNotes = evaluateQuery("notes where has no tag", baseDoc, baseRules, "BSB", demoStudyProvider);
assert(untaggedNotes.ok && untaggedNotes.items.length >= 2, "notes where has no tag finds untagged notes");
const unplannedReads = evaluateQuery("reads where plan = none", baseDoc, baseRules, "BSB", demoStudyProvider);
assert(unplannedReads.ok && unplannedReads.items.length === 2, "reads where plan = none finds unplanned reads");

// Canonical `has` & arrow query autocompletion
const hasSpaceAc = completeQuery("verses where has ", "verses where has ".length, demoStudyProvider);
assert(
  hasSpaceAc[0]?.label === "note" && hasSpaceAc.some((c) => c.label === "no") && !hasSpaceAc.some((c) => c.label === "="),
  `verses where has  completes canonical kinds + 'no' without '=' (got: ${hasSpaceAc.map((c) => c.label).join(", ")})`,
);
const hasNoPrefixAc = completeQuery("verses where has no", "verses where has no".length, demoStudyProvider);
assert(
  hasNoPrefixAc[0]?.label === "note" && hasNoPrefixAc.some((c) => c.label === "no"),
  `verses where has no (no space) suggests 'note' first alongside 'no' (got: ${hasNoPrefixAc.map((c) => c.label).join(", ")})`,
);
const hasNoSpaceAc = completeQuery("chapters where has no ", "chapters where has no ".length, demoStudyProvider);
assert(
  hasNoSpaceAc[0]?.label === "read" && hasNoSpaceAc.some((c) => c.label === "note"),
  `chapters where has no  leads with 'read' (got: ${hasNoSpaceAc.map((c) => c.label).join(", ")})`,
);
const hasListAc = completeQuery("verses where has (note, ", "verses where has (note, ".length, demoStudyProvider);
assert(
  hasListAc.some((c) => c.label === "mark") && hasListAc.some((c) => c.label === "read"),
  `verses where has (note,  completes list values (got: ${hasListAc.map((c) => c.label).join(", ")})`,
);
const arrowRhsAc = completeQuery("xrefs where NT -> ", "xrefs where NT -> ".length, demoStudyProvider);
assert(
  arrowRhsAc.some((c) => c.label === "OT") && arrowRhsAc.some((c) => c.label === "*"),
  `xrefs where NT ->  suggests scopes + '*' (got: ${arrowRhsAc.map((c) => c.label).join(", ")})`,
);
const arrowOpAc = completeQuery("xrefs where ROM.8 ", "xrefs where ROM.8 ".length, demoStudyProvider);
assert(
  arrowOpAc.some((c) => c.label === "->") && arrowOpAc.some((c) => c.label === "<->") && arrowOpAc.some((c) => c.label === "--"),
  `xrefs where ROM.8  suggests ->, <->, -- (got: ${arrowOpAc.map((c) => c.label).join(", ")})`,
);

// Dynamic activeHumanActor support in shorthand lifting, query coach & completion
assert(
  liftShorthandToQuery("my notes", demoStudyProvider, "human:sarah")?.query === "notes where by = human:sarah" &&
    liftShorthandToQuery("my highlights", demoStudyProvider, "human:sarah")?.query === "marks where by = human:sarah",
  "liftShorthandToQuery uses activeActor for 'my notes' and 'my highlights'",
);
const sarahGuide = guideQuery("notes where by me", "Expected operator (=, !=, in, not in, ~, <, <=, >, >=) after 'by'", demoStudyProvider, {
  activeActor: "human:sarah",
});
assert(
  sarahGuide.chips.some((c) => c.query === "notes where by = human:sarah"),
  `guideQuery resolves 'by me' to activeActor human:sarah (got: ${sarahGuide.chips.map((c) => c.query).join(", ")})`,
);
const sarahAc = completeQuery("notes where by = ", "notes where by = ".length, demoStudyProvider, {
  activeActor: "human:sarah",
});
assert(
  sarahAc[0]?.label === "human:sarah",
  `completeQuery leads 'by = ' with activeActor human:sarah (got: ${sarahAc[0]?.label})`,
);

// 15. route.bible dataset-powered syntax autocomplete (TSK xrefs, pericopes, topics, entities, plans, grab-bcv)
const xrefAc = completeScript("by human:dylan\n@ROM.8.1\n  xref -> ", "by human:dylan\n@ROM.8.1\n  xref -> ".length, "BSB", demoStudyProvider);
assert(
  xrefAc.some((c) => c.insertText === "JHN.3.18-19") && xrefAc.some((c) => c.insertText === "ROM.5.1"),
  `xref -> inside @ROM.8.1 suggests route.bible TSK xrefs (got: ${xrefAc.map((c) => c.label).join(", ")})`,
);

const chainAc = completeScript('by human:dylan\nchain "Seed"\n  GEN.3.15 -> ', 'by human:dylan\nchain "Seed"\n  GEN.3.15 -> '.length, "BSB", demoStudyProvider);
assert(
  chainAc[0]?.insertText === "ROM.16.20",
  `chain hop after GEN.3.15 -> leads with voted TSK xref ROM.16.20 (got: ${chainAc[0]?.label})`,
);

const echoAc = completeScript("by human:dylan\n@ROM.8\n  xref -> ", "by human:dylan\n@ROM.8\n  xref -> ".length, "BSB", demoStudyProvider);
assert(
  echoAc[0]?.insertText === "GEN.50.20",
  `chapter-level @ROM.8 xref -> leads with route.bible OT/NT echo GEN.50.20 (got: ${echoAc[0]?.label})`,
);

const dockXrefAc = completeInlineVerseInput("-> ", 3, "ROM.8.1", "BSB", demoStudyProvider);
assert(
  dockXrefAc.some((c) => c.insertText === "JHN.3.18-19"),
  "Selection Dock `-> ` suggests route.bible TSK cross-references for the selected verse",
);

const anchorPericopeAc = completeScript("by human:dylan\n@", "by human:dylan\n@".length, "BSB", demoStudyProvider, {
  currentChapter: "ROM.8",
});
assert(
  anchorPericopeAc.some((c) => c.insertText === "ROM.8.1-11" && c.detail.includes("Flesh vs. Spirit")) &&
    anchorPericopeAc.some((c) => c.insertText === "ROM.8.28"),
  "typing `@` in Romans 8 suggests route.bible pericope sections & chapter key verse",
);

const rangePericopeAc = completeScript("by human:dylan\n@ROM.8.1-", "by human:dylan\n@ROM.8.1-".length, "BSB", demoStudyProvider);
assert(
  rangePericopeAc[0]?.insertText === "ROM.8.1-11",
  "progressive range `@ROM.8.1-` suggests matching pericope ROM.8.1-11 first",
);

const verseProgAc = completeScript("by human:dylan\n@Rom 8:1", "by human:dylan\n@Rom 8:1".length, "BSB", demoStudyProvider);
assert(
  verseProgAc.some((c) => c.insertText === "ROM.8.1" && c.detail.toLowerCase().includes("no condemnation")),
  "grab-bcv progressive `@Rom 8:1` normalizes to canonical ROM.8.1 with BSB text preview",
);

const tagScriptAc = completeScript('by human:dylan\n@ROM.8.1\n  mark blue "no condemnation" #', 'by human:dylan\n@ROM.8.1\n  mark blue "no condemnation" #'.length, "BSB", demoStudyProvider);
assert(
  tagScriptAc.some((c) => c.label === "#condemnation") && tagScriptAc.some((c) => c.label === "#grace"),
  `typing # inside @ROM.8.1 suggests passage-specific route.bible topics (got: ${tagScriptAc.map((c) => c.label).join(", ")})`,
);

const dockTagAc = completeInlineVerseInput("Pierced for our sins #at", "Pierced for our sins #at".length, "ISA.53.5", "BSB", demoStudyProvider);
assert(
  dockTagAc.some((c) => c.label === "#atonement"),
  "Selection Dock `#at` on ISA.53.5 suggests #atonement from route.bible topics",
);

const entScriptAc = completeScript('by human:dylan\nrule "David"\n  where entity = dav', 'by human:dylan\nrule "David"\n  where entity = dav'.length, "BSB", demoStudyProvider);
assert(
  entScriptAc[0]?.insertText === '"David"' && entScriptAc[0]?.detail.includes("person"),
  "where `entity = dav` suggests David with route.bible entity metadata",
);

const entQueryAc = completeQuery("verses where entity = jer", "verses where entity = jer".length, demoStudyProvider);
assert(
  entQueryAc.some((c) => c.label === '"Jerusalem"' && c.detail.includes("place")),
  "query `entity = jer` suggests Jerusalem with route.bible place metadata",
);

const planBracketAc = completeScript('by human:dylan\n@ROM.8\n  read 2026-12-16 [plan "', 'by human:dylan\n@ROM.8\n  read 2026-12-16 [plan "'.length, "BSB", demoStudyProvider);
assert(
  planBracketAc.some((c) => c.label === '"The Bible in a Year"'),
  "[plan autocomplete suggests route.bible reading plans",
);

const phraseBeforeQuoteAc = completeScript("by human:dylan\n@ROM.8.1\n  mark blue ", "by human:dylan\n@ROM.8.1\n  mark blue ".length, "BSB", demoStudyProvider);
assert(
  phraseBeforeQuoteAc.some((c) => c.label.includes("no condemnation") && c.insertText.startsWith('"')),
  "typing `mark blue ` immediately suggests quoted phrases from the verse",
);

// 16. Omnibox verbatim & near-verbatim suggestion highlighting
function fmtHl(text: string, query: string): string {
  return splitOmniHighlight(text, extractOmniHighlightSpec(query))
    .map((s) => (s.match ? `[${s.text}]` : s.text))
    .join("");
}

assert(
  fmtHl("Therefore there is now no condemnation for those in Christ.", "no condemnation") ===
    "Therefore there is now [no condemnation] for those in Christ.",
  "verbatim multi-word phrase bolds exact phrase including space",
);
assert(
  fmtHl("Switch layout to Verse-by-Verse (VBV)", "verse by verse") ===
    "Switch layout to [Verse-by-Verse] (VBV)",
  "verbatim phrase matches across hyphens",
);
assert(
  fmtHl("Forgive us our debts, as we also have forgiven our debtors.", "forgiving") ===
    "[Forgive] us our debts, as we also have [forgiven] our debtors.",
  "near-verbatim stem matches inflections (forgiving -> Forgive / forgiven)",
);
assert(
  fmtHl("Because of the LORD's loving devotion we are not consumed.", "love") ===
    "Because of the LORD's [loving] devotion we are not consumed.",
  "near-verbatim stem matches love -> loving",
);
assert(
  fmtHl("Through faith into this grace in which we stand.", "grace in romans") ===
    "Through faith into this [grace] in which we stand.",
  "shorthand `grace in romans` bolds grace without bolding stopword `in`",
);
assert(
  fmtHl("Romans 5:2", "grace in romans") === "[Romans] 5:2",
  "shorthand `grace in romans` bolds scope word Romans in title",
);
assert(
  fmtHl("He is righteous and His righteousness endures.", "righeous") ===
    "He is [righteous] and His righteousness endures.",
  "1-edit typo on >=5 char word matches near-verbatim",
);
assert(
  fmtHl("No sin in the son of God.", "sin") === "No [sin] in the son of God.",
  "short words do not fuzzy-match unrelated words like sin/son",
);
assert(
  fmtHl("There is now no condemnation.", "verses where text ~ /condemn/i") ===
    "There is now no [condemnation].",
  "structured query extracts text ~ /.../ clause for highlighting",
);
assert(
  fmtHl("There is now no condemnation.", 'ref in ROM.8 contains "condemnation"') ===
    "There is now no [condemnation].",
  "targetless `ref in ROM.8 contains \"condemnation\"` highlights matched text",
);
assert(
  fmtHl("Set free from the law of sin and death.", 'verses where word = "sin"') ===
    "Set free from the law of [sin] and death.",
  "structured `word = \"sin\"` extracts word token for highlighting",
);

// ---------------------------------------------------------------------------
// Single-Repo GitHub Sync, 3-Way Semantic `.leaf` Merge, & Stateless Worker OAuth
// ---------------------------------------------------------------------------
{
  // 1. UTF-8 Base64 round-trip with Greek, Hebrew, em-dashes, and >100 KB payload
  const unicodeSample = `title "Romans 8 — πνεῦμα (G4151) & חֶסֶד (H2617)"\nv11n eng\nby human:dylan\n`;
  assert(
    decodeUtf8Base64(encodeUtf8Base64(unicodeSample)) === unicodeSample,
    "encodeUtf8Base64/decodeUtf8Base64 preserves Greek, Hebrew, and em-dash UTF-8",
  );
  const largePayload = unicodeSample.repeat(1800); // > 130 KB
  assert(
    decodeUtf8Base64(encodeUtf8Base64(largePayload)) === largePayload,
    "encodeUtf8Base64/decodeUtf8Base64 handles multi-chunk large .leaf files",
  );

  // 2. Repository slug normalization
  const s1 = normalizeRepoSlug("https://github.com/dpshde/bible-study.git");
  assert(s1?.owner === "dpshde" && s1?.repo === "bible-study", "normalizeRepoSlug parses HTTPS .git URLs");
  const s2 = normalizeRepoSlug("git@github.com:dpshde/bible-study.git");
  assert(s2?.owner === "dpshde" && s2?.repo === "bible-study", "normalizeRepoSlug parses SSH URLs");
  assert(normalizeRepoSlug("not-a-slug") === null, "normalizeRepoSlug rejects malformed slugs");

  // 2b. Blank `.leaf` initializer generates valid header-only document with zero errors
  const blankDocSrc = makeBlankLeafSource("dpshde");
  const blankParsed = parseDocument(blankDocSrc);
  assert(
    blankParsed.header.by === "human:dpshde" &&
      blankParsed.artifacts.length === 0 &&
      blankParsed.diagnostics.length === 0,
    "makeBlankLeafSource produces a clean valid empty .leaf document",
  );

  // 3. 3-way semantic `.leaf` merge (concurrent additions + deletions + human verification preservation)
  const baseLeaf = `title "Lifelong Study"
v11n eng
by human:dylan
date 2026-12-16

@ROM.8.1
  mark blue "no condemnation" #justification
  note "Old draft to delete on phone"
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]

@ROM.8.28
  mark gold #providence
`;
  // Phone deletes old draft note & adds a new verse highlight on ROM.8.2
  const phoneLeaf = `title "Lifelong Study"
v11n eng
by human:dylan
date 2026-12-16

@ROM.8.1
  mark blue "no condemnation" #justification
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon]

@ROM.8.2
  mark green "Spirit of life" #spirit

@ROM.8.28
  mark gold #providence
`;
  // Laptop verifies the AI xref on ROM.8.1 & adds a margin note on ROM.8.28
  const laptopLeaf = `title "Lifelong Study"
v11n eng
by human:dylan
date 2026-12-16

@ROM.8.1
  mark blue "no condemnation" #justification
  note "Old draft to delete on phone"
  xref -> ISA.53.5 [rel fulfills, by ai:gemini-4-neon, verified human:dylan 2026-12-16]

@ROM.8.28
  mark gold #providence
  note "Anchored to v. 29 conformity to Christ." #providence
`;

  const mergedRes = mergeLeafForSync(phoneLeaf, laptopLeaf, baseLeaf, formatDocument);
  assert(mergedRes.strategy === "merged-3way", "divergent edits use 3-way semantic merge");
  assert(
    !mergedRes.merged.includes("Old draft to delete on phone"),
    "3-way merge respects intentional local deletion instead of resurrecting deleted notes",
  );
  assert(
    mergedRes.merged.includes('mark green "Spirit of life" #spirit'),
    "3-way merge preserves concurrent phone highlight",
  );
  assert(
    mergedRes.merged.includes("Anchored to v. 29 conformity to Christ."),
    "3-way merge preserves concurrent laptop margin note",
  );
  assert(
    mergedRes.merged.includes("verified human:dylan 2026-12-16"),
    "3-way merge preserves human verification stamp on ai:* proposal",
  );
  assert(mergedRes.stats.respectedDeletions === 1, "3-way merge reports 1 respected deletion");

  // Fast-forward remote when local matches base
  const ffRemote = mergeLeafForSync(baseLeaf, laptopLeaf, baseLeaf, formatDocument);
  assert(ffRemote.strategy === "fast-forward-remote" && ffRemote.changed, "unchanged local fast-forwards to remote");

  // 4. Mocked browser-direct GitHub pull/push + 304 ETag + >1 MB blob fallback + 409 auto-merge + 401 refresh
  const baseCfg: GitHubSyncConfig = {
    mode: "app",
    login: "dylan",
    owner: "dylan",
    repo: "bible-study",
    branch: "main",
    path: "study.leaf",
    accessToken: "ghu_initial",
    refreshToken: "ghr_valid",
    expiresAt: Date.now() + 3600_000,
    installationId: 42,
    remoteSha: "sha_base",
    etag: '"etag-1"',
    lastSyncedAt: null,
    baseSource: baseLeaf,
  };

  // 4a. 304 Not Modified (ETag costs 0 rate-limit)
  const pull304 = await pullRemoteLeaf(baseCfg, {
    fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      assert(hdrs["If-None-Match"] === '"etag-1"', "pullRemoteLeaf sends If-None-Match ETag header");
      return new Response(null, { status: 304 });
    }) as typeof fetch,
  });
  assert(pull304.status === "unchanged", "304 response resolves cleanly as unchanged");

  // 4b. >1 MB Git Blobs API fallback
  let hitBlobEndpoint = false;
  const pullLarge = await pullRemoteLeaf(baseCfg, {
    ignoreEtag: true,
    fetchImpl: (async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/contents/")) {
        return new Response(
          JSON.stringify({ sha: "sha_large_999", content: "", encoding: "none", size: 2_500_000 }),
          { status: 200, headers: { "Content-Type": "application/json", etag: '"etag-large"' } },
        );
      }
      if (u.includes("/git/blobs/sha_large_999")) {
        hitBlobEndpoint = true;
        return new Response(laptopLeaf, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch,
  });
  assert(hitBlobEndpoint && pullLarge.status === "pulled" && pullLarge.content === laptopLeaf, ">1 MB file falls back to /git/blobs/{sha}");

  // 4c. 409 Conflict -> automatic pull + 3-way semantic merge + retry PUT
  let putCalls = 0;
  let lastPushedText = "";
  const pushConflict = await pushRemoteLeaf(baseCfg, phoneLeaf, "Highlight ROM.8.2", {
    formatFn: formatDocument,
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PUT" && u.includes("/contents/study.leaf")) {
        putCalls++;
        const body = JSON.parse(String(init?.body ?? "{}")) as { sha?: string; content?: string };
        if (putCalls === 1) {
          assert(body.sha === "sha_base", "first PUT sends stale base SHA");
          return new Response(JSON.stringify({ message: "study.leaf does not match sha_base" }), { status: 409 });
        }
        assert(body.sha === "sha_remote_head", "retry PUT uses fresh remote SHA after merge");
        lastPushedText = decodeUtf8Base64(body.content ?? "");
        return new Response(
          JSON.stringify({ content: { sha: "sha_merged_head" }, commit: { sha: "commit_merged_1" } }),
          { status: 200 },
        );
      }
      if (method === "GET" && u.includes("/contents/study.leaf")) {
        return new Response(
          JSON.stringify({ sha: "sha_remote_head", content: encodeUtf8Base64(laptopLeaf), encoding: "base64" }),
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch,
  });
  assert(pushConflict.status === "merged" && putCalls === 2, "409 Conflict auto-merges and retries PUT once");
  assert(
    lastPushedText.includes("Spirit of life") &&
      lastPushedText.includes("Anchored to v. 29") &&
      !lastPushedText.includes("Old draft to delete"),
    "409 auto-merged commit preserves both devices' edits and local deletion",
  );

  // 4d. Automatic 401 token refresh via stateless Worker /api/github/oauth/refresh
  let refreshCalled = false;
  const pullRefresh = await pullRemoteLeaf(baseCfg, {
    ignoreEtag: true,
    fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      if (u === "/api/github/oauth/refresh") {
        refreshCalled = true;
        return new Response(
          JSON.stringify({ accessToken: "ghu_refreshed", refreshToken: "ghr_next", expiresAt: Date.now() + 28800_000 }),
          { status: 200 },
        );
      }
      if (hdrs.Authorization === "Bearer ghu_initial") {
        return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
      }
      if (hdrs.Authorization === "Bearer ghu_refreshed") {
        return new Response(
          JSON.stringify({ sha: "sha_fresh", content: encodeUtf8Base64(laptopLeaf), encoding: "base64" }),
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch,
  });
  assert(
    refreshCalled && pullRefresh.status === "pulled" && pullRefresh.config.accessToken === "ghu_refreshed",
    "401 on expiring GitHub App token transparently refreshes and retries",
  );

  // 4e. Brand-new 0-commit empty repo: PUT with `branch: "main"` returns 404 -> retries without `branch` and succeeds
  let emptyRepoPutCalls = 0;
  const emptyRepoCfg: GitHubSyncConfig = { ...baseCfg, remoteSha: null, baseSource: null };
  const pushEmpty = await pushRemoteLeaf(emptyRepoCfg, phoneLeaf, "Initial commit", {
    fetchImpl: (async (_url: RequestInfo | URL, init?: RequestInit) => {
      emptyRepoPutCalls++;
      const body = JSON.parse(String(init?.body ?? "{}")) as { branch?: string };
      if (emptyRepoPutCalls === 1) {
        assert(body.branch === "main", "first PUT includes branch");
        return new Response(JSON.stringify({ message: "Branch main not found" }), { status: 404 });
      }
      assert(body.branch === undefined, "empty-repo retry omits branch so GitHub initializes default branch");
      return new Response(
        JSON.stringify({ content: { sha: "sha_init_1" }, commit: { sha: "commit_init_1" } }),
        { status: 201 },
      );
    }) as typeof fetch,
  });
  assert(
    pushEmpty.status === "pushed" && emptyRepoPutCalls === 2 && pushEmpty.config.remoteSha === "sha_init_1",
    "pushRemoteLeaf initializes a 0-commit empty GitHub repo automatically",
  );

  // 4f. pullRemoteLeaf distinguishes unauthorized/missing repo from an accessible empty repo
  let accessErrThrown = false;
  try {
    await pullRemoteLeaf(emptyRepoCfg, {
      ignoreEtag: true,
      fetchImpl: (async () => new Response(JSON.stringify({ message: "Not Found" }), { status: 404 })) as typeof fetch,
    });
  } catch (e) {
    accessErrThrown = e instanceof Error && e.message.includes("cannot access");
  }
  assert(accessErrThrown, "pullRemoteLeaf throws a clear access error when repo itself returns 404");

  // 5. Stateless Worker OAuth config & security checks
  const dummyAssets = { fetch: async () => new Response("ok", { status: 200 }) };
  const cfgOffRes = await workerHandler.fetch(new Request("https://interleaf.app/api/github/config"), {
    ASSETS: dummyAssets,
  });
  const cfgOff = (await cfgOffRes.json()) as { oauthEnabled: boolean };
  assert(cfgOff.oauthEnabled === false, "Worker /api/github/config reports oauthEnabled=false without secrets");
  assert(cfgOffRes.headers.get("cache-control") === "no-store", "Worker /api/github/config sets Cache-Control: no-store");

  const cfgOnRes = await workerHandler.fetch(new Request("https://interleaf.app/api/github/config"), {
    ASSETS: dummyAssets,
    GITHUB_CLIENT_ID: "Iv1.test",
    GITHUB_CLIENT_SECRET: "secret_test",
    GITHUB_APP_SLUG: "interleaf-sync",
  });
  const cfgOn = (await cfgOnRes.json()) as { oauthEnabled: boolean; appSlug: string | null };
  assert(
    cfgOn.oauthEnabled === true && cfgOn.appSlug === "interleaf-sync",
    "Worker /api/github/config reports oauthEnabled=true and appSlug when configured",
  );

  const crossOriginRes = await workerHandler.fetch(
    new Request("https://interleaf.app/api/github/oauth/exchange", {
      method: "POST",
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      body: JSON.stringify({ code: "abc" }),
    }),
    { ASSETS: dummyAssets, GITHUB_CLIENT_ID: "Iv1.test", GITHUB_CLIENT_SECRET: "secret_test" },
  );
  assert(crossOriginRes.status === 403, "Worker rejects cross-origin OAuth token exchange with 403");

  // 6. Content-addressed IndexedDB hashing & layer signature helpers
  const hA1 = await contentHash(phoneLeaf);
  const hA2 = await contentHash(phoneLeaf);
  const hB = await contentHash(laptopLeaf);
  assert(hA1.length >= 16 && hA1 === hA2 && hA1 !== hB, "contentHash is deterministic and distinct for different .leaf texts");
  assert(
    sanitizeLayerFilename("Commentary / Romans 8 Notes") === "Romans-8-Notes.leaf",
    "sanitizeLayerFilename normalizes paths and enforces .leaf extension",
  );
  const sig1 = computeLayersSignature([
    { name: "b.leaf", source: "by human:dylan\r\n" },
    { name: "a", source: "by human:dylan\n" },
  ]);
  const sig2 = computeLayersSignature([
    { name: "a.leaf", source: "by human:dylan" },
    { name: "b.leaf", source: "by human:dylan" },
  ]);
  assert(sig1 === sig2 && sig1.length > 0, "computeLayersSignature is order-independent and CRLF-normalized");

  // 7. Historical commit log parentSha + fetchRemoteFileAtRef (base64, >1 MB blob fallback, 404 -> null)
  const logRes = await fetchRemoteCommitLog(baseCfg, (async () =>
    new Response(
      JSON.stringify([
        {
          sha: "aaaa111122223333",
          parents: [{ sha: "0000111122223333" }],
          commit: { message: "Add Romans 8 notes\n\nExtra body", author: { name: "Dylan", date: "2026-12-16T12:00:00Z" } },
          html_url: "https://github.com/dylan/bible-study/commit/aaaa111122223333",
        },
        {
          sha: "0000111122223333",
          parents: [],
          commit: { message: "Initial commit", author: { name: "Dylan", date: "2026-12-15T12:00:00Z" } },
        },
      ]),
      { status: 200 },
    )) as typeof fetch);
  assert(
    logRes.commits.length === 2 &&
      logRes.commits[0].parentSha === "0000111122223333" &&
      logRes.commits[1].parentSha === null,
    "fetchRemoteCommitLog populates parentSha for inline commit diffs",
  );

  let fetchedRefBlob = false;
  const refLarge = await fetchRemoteFileAtRef(baseCfg, "aaaa111122223333", {
    fetchImpl: (async (url: RequestInfo | URL) => {
      const u = String(url);
      if (u.includes("/contents/study.leaf?ref=aaaa111122223333")) {
        return new Response(JSON.stringify({ sha: "blob_hist_99", content: "", encoding: "none" }), { status: 200 });
      }
      if (u.includes("/git/blobs/blob_hist_99")) {
        fetchedRefBlob = true;
        return new Response(phoneLeaf, { status: 200 });
      }
      return new Response("missing", { status: 404 });
    }) as typeof fetch,
  });
  assert(fetchedRefBlob && refLarge.content === phoneLeaf, "fetchRemoteFileAtRef falls back to /git/blobs/{sha} for >1 MB historical snapshots");

  const refMissing = await fetchRemoteFileAtRef(baseCfg, "0000111122223333", {
    fetchImpl: (async () => new Response("Not Found", { status: 404 })) as typeof fetch,
  });
  assert(refMissing.content === null, "fetchRemoteFileAtRef returns null cleanly on 404");

  // 8. pullRemoteLayers (404 -> [] and populated layers/*.leaf)
  const emptyLayersPull = await pullRemoteLayers(
    baseCfg,
    (async () => new Response("Not Found", { status: 404 })) as typeof fetch,
  );
  assert(
    emptyLayersPull.layers.length === 0 && emptyLayersPull.config.syncedLayersSig === "",
    "pullRemoteLayers handles missing layers/ folder with zero errors",
  );

  const layerSrc = 'by source:tsk\n@ROM.8.1\n  xref -> JHN.3.18 [rel parallel]\n';
  const popLayersPull = await pullRemoteLayers(baseCfg, (async (url: RequestInfo | URL) => {
    const u = String(url);
    if (u.endsWith("/contents/layers?ref=main")) {
      return new Response(
        JSON.stringify([
          { type: "file", name: "tsk.leaf", path: "layers/tsk.leaf" },
          { type: "file", name: "README.md", path: "layers/README.md" },
        ]),
        { status: 200 },
      );
    }
    if (u.includes("/contents/layers/tsk.leaf?ref=main")) {
      return new Response(
        JSON.stringify({ sha: "sha_tsk", content: encodeUtf8Base64(layerSrc), encoding: "base64" }),
        { status: 200 },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch);
  assert(
    popLayersPull.layers.length === 1 &&
      popLayersPull.layers[0].name === "tsk.leaf" &&
      popLayersPull.layers[0].source === layerSrc &&
      (popLayersPull.config.syncedLayerNames?.length ?? 0) === 1,
    "pullRemoteLayers fetches layers/*.leaf files and ignores non-.leaf files",
  );

  // 9. pushRemoteStudyAndLayers: atomic Git Data Trees commit + safe layer deletion + 422 merge retry
  let treePatchBodies: Array<{ base_tree: string; tree: Array<{ path: string; content?: string; sha?: string | null }> }> = [];
  let refPatchAttempts = 0;
  const atomicCfg: GitHubSyncConfig = {
    ...baseCfg,
    syncedLayerNames: ["old-removed.leaf", "already-gone.leaf"],
    syncedLayersSig: "prev-sig",
  };
  const atomicPush = await pushRemoteStudyAndLayers(
    atomicCfg,
    phoneLeaf,
    [{ name: "tsk.leaf", source: layerSrc }],
    "Add TSK layer",
    {
      formatFn: formatDocument,
      fetchImpl: (async (url: RequestInfo | URL, init?: RequestInit) => {
        const u = String(url);
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET" && u.endsWith("/git/ref/heads/main")) {
          return new Response(JSON.stringify({ object: { sha: refPatchAttempts === 0 ? "head_1" : "head_2" } }), { status: 200 });
        }
        if (method === "GET" && u.includes("/git/commits/head_")) {
          return new Response(JSON.stringify({ tree: { sha: "base_tree_1" } }), { status: 200 });
        }
        if (method === "GET" && u.includes("/contents/layers?ref=main")) {
          // Only old-removed.leaf still exists remotely; already-gone.leaf was deleted externally
          return new Response(JSON.stringify([{ type: "file", name: "old-removed.leaf" }]), { status: 200 });
        }
        if (method === "POST" && u.endsWith("/git/trees")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as (typeof treePatchBodies)[number];
          treePatchBodies.push(body);
          return new Response(
            JSON.stringify({ sha: "new_tree_1", tree: [{ path: "study.leaf", sha: "sha_primary_new" }] }),
            { status: 201 },
          );
        }
        if (method === "POST" && u.endsWith("/git/commits")) {
          return new Response(JSON.stringify({ sha: "new_commit_atomic" }), { status: 201 });
        }
        if (method === "PATCH" && u.endsWith("/git/refs/heads/main")) {
          refPatchAttempts++;
          if (refPatchAttempts === 1) {
            return new Response(JSON.stringify({ message: "Update is not a fast forward" }), { status: 422 });
          }
          return new Response(JSON.stringify({ object: { sha: "new_commit_atomic" } }), { status: 200 });
        }
        if (method === "GET" && u.includes("/contents/study.leaf?ref=main")) {
          return new Response(
            JSON.stringify({ sha: "sha_remote_head", content: encodeUtf8Base64(laptopLeaf), encoding: "base64" }),
            { status: 200 },
          );
        }
        return new Response(`unexpected ${method} ${u}`, { status: 500 });
      }) as typeof fetch,
    },
  );
  assert(
    atomicPush.status === "merged" &&
      refPatchAttempts === 2 &&
      treePatchBodies.length === 2 &&
      atomicPush.config.syncedLayerNames?.join(",") === "tsk.leaf",
    "pushRemoteStudyAndLayers retries 422 non-fast-forward conflict with 3-way merge in a single atomic tree commit",
  );
  const finalTree = treePatchBodies[1].tree;
  assert(
    finalTree.some((e) => e.path === "study.leaf" && e.content?.includes("Spirit of life") && e.content?.includes("Anchored to v. 29")) &&
      finalTree.some((e) => e.path === "layers/tsk.leaf" && e.content === layerSrc) &&
      finalTree.some((e) => e.path === "layers/old-removed.leaf" && e.sha === null) &&
      !finalTree.some((e) => e.path === "layers/already-gone.leaf"),
    "atomic tree commit writes merged study.leaf + layers/tsk.leaf, deletes existing old-removed.leaf, and skips already-gone.leaf",
  );
}

// ---------------------------------------------------------------------------
// Clean Markdown / Obsidian Export (Rust WASM) & Zero-Account Local Folder Sync
// ---------------------------------------------------------------------------
{
  const mdOut = exportToMarkdown(PRESETS[0].source, {
    wikilinks: false,
    includeRules: true,
    includeFrontmatter: true,
  });
  assert(mdOut.startsWith("---\ntitle: ") && !mdOut.includes("interleaf-generated: true"), "exportToMarkdown emits clean YAML frontmatter without internal plumbing");
  assert(
    mdOut.includes("<details>\n<summary><em>Contents") && mdOut.includes("> - [Romans](#romans)"),
    "exportToMarkdown emits collapsible muted Table of Contents",
  );
  assert(
    mdOut.includes("## Romans\n\n") &&
      (mdOut.includes("### [Romans 8:1-2](https://route.bible/rom.8.1-2)") ||
        mdOut.includes("### [Romans 8:1–2](https://route.bible/rom.8.1-2)")),
    "exportToMarkdown emits book-grouped auto-linked passage headings",
  );
  assert(mdOut.includes("> ==") && mdOut.includes("> — *Highlight:"), "exportToMarkdown emits ==highlight== syntax with color note");
  assert(mdOut.includes("ai:gemini-4-neon · proposed"), "exportToMarkdown preserves strict AI provenance visibly");

  // Verify grab-bcv inline auto-linking on natural-language refs inside notes
  const inlineSample = `title "Inline Refs"\nv11n eng\nby human:dylan\n\n@DEU.22.21\n  note:\n    - Like Deuteronomy 21:21 and 1 Corinthians 5:13 (cf. Jude 24 and 2 John 1:5)\n`;
  const inlineMd = exportToMarkdown(inlineSample, { wikilinks: false, includeFrontmatter: true });
  assert(
    inlineMd.includes("[Deuteronomy 21:21](https://route.bible/deu.21.21)") &&
      inlineMd.includes("[1 Corinthians 5:13](https://route.bible/1co.5.13)") &&
      inlineMd.includes("[Jude 24](https://route.bible/jud.1.24)") &&
      inlineMd.includes("[2 John 1:5](https://route.bible/2jn.1.5)"),
    `exportToMarkdown auto-links all inline Bible refs via grab-bcv (got:\n${inlineMd})`,
  );
  const inlineBack = importToLeaf(inlineMd, { format: "markdown" });
  assert(
    !inlineBack.source.includes("https://route.bible/") &&
      inlineBack.source.includes("Like Deuteronomy 21:21 and 1 Corinthians 5:13"),
    `route.bible auto-links unwrap cleanly on re-import (got:\n${inlineBack.source})`,
  );

  // Strict 100% field-by-field semantic round-trip (.leaf -> exportToMarkdown+grab-bcv -> importToLeaf) across EVERY valid preset
  const presetSnapshot = (doc: ReturnType<typeof parseDocument>) => {
    const marks: string[] = [];
    const notes: string[] = [];
    const xrefs: string[] = [];
    const reads: string[] = [];
    for (const a of doc.artifacts) {
      if (a.kind === "mark") {
        marks.push(
          JSON.stringify([
            a.ref,
            a.style,
            a.quote ?? null,
            a.tr ?? null,
            [...a.tags].sort(),
            a.blame.by,
            a.blame.verifiedBy ?? null,
            a.blame.verifiedDate ?? null,
            a.blame.date ?? null,
          ]),
        );
      } else if (a.kind === "note") {
        notes.push(
          JSON.stringify([
            a.ref,
            a.text,
            [...a.tags].sort(),
            a.blame.by,
            a.blame.verifiedBy ?? null,
            a.blame.verifiedDate ?? null,
            a.blame.date ?? null,
          ]),
        );
      } else if (a.kind === "xref") {
        xrefs.push(
          JSON.stringify([
            a.from,
            a.to,
            a.bidirectional,
            a.rel,
            a.fromChain,
            a.blame.by,
            a.blame.verifiedBy ?? null,
            a.blame.verifiedDate ?? null,
            a.blame.date ?? null,
          ]),
        );
      } else if (a.kind === "read") {
        reads.push(JSON.stringify([a.ref, a.date, a.plan ?? null, a.tr ?? null, a.blame.by]));
      }
    }
    return JSON.stringify({
      header: {
        title: doc.header.title ?? null,
        v11n: doc.header.v11n,
        by: doc.header.by ?? null,
        date: doc.header.date ?? null,
      },
      marks: marks.sort(),
      notes: notes.sort(),
      xrefs: xrefs.sort(),
      reads: reads.sort(),
      chains: doc.chains
        .map((c) =>
          JSON.stringify([
            c.name,
            c.rel,
            c.refs,
            c.blame.by,
            c.blame.verifiedBy ?? null,
            c.blame.verifiedDate ?? null,
            c.blame.date ?? null,
          ]),
        )
        .sort(),
      rules: doc.rules
        .map((r) =>
          JSON.stringify([
            r.name,
            r.whereExpr,
            r.style ?? null,
            [...r.tags].sort(),
            [...r.applyTags].sort(),
            r.blame.by,
            r.blame.verifiedBy ?? null,
            r.blame.verifiedDate ?? null,
            r.blame.date ?? null,
          ]),
        )
        .sort(),
    });
  };

  for (const preset of PRESETS) {
    const beforeDoc = parseDocument(preset.source);
    if (beforeDoc.diagnostics.some((d) => d.severity === "error")) continue;
    const exportedMd = exportToMarkdown(preset.source, {
      wikilinks: false,
      includeRules: true,
      includeFrontmatter: true,
    });
    const reimported = importToLeaf(exportedMd, { format: "markdown" });
    const afterDoc = parseDocument(reimported.source);
    assert(
      afterDoc.diagnostics.filter((d) => d.severity === "error").length === 0,
      `preset ${preset.id} MD round-trip has 0 parse errors`,
    );
    assert(
      presetSnapshot(beforeDoc) === presetSnapshot(afterDoc),
      `preset ${preset.id} 100% semantic .leaf -> .md -> .leaf round-trip mismatch!\nBEFORE: ${presetSnapshot(beforeDoc)}\nAFTER:  ${presetSnapshot(afterDoc)}`,
    );
  }

  const reimportMd = importToLeaf(mdOut, { format: "markdown" });
  const reimportDoc = parseDocument(reimportMd.source);
  assert(
    reimportDoc.diagnostics.filter((d) => d.severity === "error").length === 0,
    "Markdown export re-imports cleanly with 0 errors",
  );
  assert(
    reimportMd.importedMarks >= 1 &&
      reimportMd.importedNotes >= 1 &&
      reimportMd.importedReads >= 1 &&
      reimportDoc.chains.length >= 1,
    "Markdown round-trip preserves marks, notes, reads, and chains",
  );

  const vault = exportToObsidianVault(PRESETS[0].source, { wikilinks: true, includeRules: true, includeFrontmatter: true });
  assert(vault.bookCount >= 2 && vault.chainCount >= 1, "exportToObsidianVault produces per-book and per-chain notes");
  assert(vault.files.some((f) => f.path === "Index.md" && f.content.includes("[[Books/Romans|Romans]]")), "Obsidian vault includes Index.md MOC");
  assert(vault.files.some((f) => f.path === "Books/Romans.md" && f.content.includes("[[")), "Obsidian vault book note includes [[wikilinks]]");

  // In-memory mock FileSystemDirectoryHandle to test two-way local folder / Obsidian sync
  class MockDir implements ObsidianFolderHandleLike {
    readonly kind = "directory" as const;
    files = new Map<string, string>();
    dirs = new Map<string, MockDir>();
    constructor(public readonly name: string) {}
    async queryPermission(): Promise<"granted"> {
      return "granted";
    }
    async requestPermission(): Promise<"granted"> {
      return "granted";
    }
    async getFileHandle(name: string, opts?: { create?: boolean }): Promise<ObsidianFileHandleLike> {
      if (!this.files.has(name)) {
        if (opts?.create) this.files.set(name, "");
        else throw new Error("NotFoundError");
      }
      const dir = this;
      return {
        kind: "file",
        name,
        async getFile() {
          const text = dir.files.get(name) ?? "";
          return { size: text.length, text: async () => text } as unknown as File;
        },
        async createWritable() {
          let buf = "";
          return {
            async write(data: string | Blob | BufferSource) {
              buf += typeof data === "string" ? data : "";
            },
            async close() {
              dir.files.set(name, buf);
            },
          };
        },
      };
    }
    async getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<ObsidianFolderHandleLike> {
      let d = this.dirs.get(name);
      if (!d) {
        if (opts?.create) {
          d = new MockDir(name);
          this.dirs.set(name, d);
        } else {
          throw new Error("NotFoundError");
        }
      }
      return d;
    }
    async *entries(): AsyncIterable<[string, ObsidianEntryHandleLike]> {
      for (const [n] of this.files) {
        yield [n, await this.getFileHandle(n)];
      }
      for (const [n, d] of this.dirs) {
        yield [n, d];
      }
    }
  }

  const mockVault = new MockDir("BibleVault");
  mockVault.files.set(
    "sermon-notes.md",
    "## Romans 8:28\nAll things work together for good. #providence\n",
  );
  const obsSync = await syncLocalObsidianFolder(mockVault, PRESETS[0].source, null);
  assert(obsSync.ok && obsSync.importedMdCount === 1, "local Obsidian folder sync imports user-authored .md notes");
  assert(
    Boolean(obsSync.source?.includes("@ROM.8.28")) &&
      Boolean(mockVault.files.get("study.leaf")?.includes("@ROM.8.28")) &&
      Boolean(mockVault.files.get("Index.md")?.includes("[[Books/Romans|Romans]]")) &&
      Boolean(mockVault.dirs.get("Books")?.files.get("Romans.md")?.includes("All things work together for good.")),
    "local Obsidian folder sync writes merged study.leaf, Index.md, and Books/Romans.md",
  );
}

console.log(`ALL CONFORMANCE VECTORS + ROUND-TRIP ASSERTIONS PASSED (${checks} checks).`);
