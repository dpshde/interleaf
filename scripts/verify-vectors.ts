import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { expandRefToVerses, humanRefLabel, parseRef } from "../src/core/bible";
import {
  applyGuiMarkToSource,
  applyGuiPhraseMarkToSource,
  applyGuiReadToSource,
  buildGitBundle,
  combineDocumentsToSource,
  deleteLinesFromSource,
  evaluateQuery,
  evaluateRules,
  formatDocument,
  importToLeaf,
  liftShorthandToQuery,
  mergeDocuments,
  orderDocument,
  parseDocument,
  parseQueryParts,
  passageTouchHistory,
  updateNoteLinesInSource,
  verifyLineInSource,
} from "../src/core/lang";
import { PRESETS } from "../src/core/presets";
import { initInterleafWasm } from "../src/core/wasm-bridge";
import { demoStudyProvider } from "../src/demo-provider";

await initInterleafWasm();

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

// 10. Auto-ordering modes (canonical, chronological, recent, date-added, date-modified)
const unorderedSrc = `title "Order Test"
v11n eng
by human:dylan

@ROM.8.1
  note "Added in March" [date 2026-03-01]

@GEN.1.1
  note "Added in Jan" [date 2026-01-10]

@PSA.23.1
  note "Added in Feb, edited later" [date 2026-02-05]
`;
const ordCanon = orderDocument(unorderedSrc, "canonical");
assert(
  ordCanon.indexOf("@GEN.1.1") < ordCanon.indexOf("@PSA.23.1") &&
    ordCanon.indexOf("@PSA.23.1") < ordCanon.indexOf("@ROM.8.1"),
  "canonical order: GEN < PSA < ROM",
);
const ordChrono = orderDocument(unorderedSrc, "chronological");
assert(
  ordChrono.indexOf("@GEN.1.1") < ordChrono.indexOf("@PSA.23.1") &&
    ordChrono.indexOf("@PSA.23.1") < ordChrono.indexOf("@ROM.8.1"),
  "chronological order: Jan < Feb < Mar",
);
const ordRecent = orderDocument(unorderedSrc, "recent");
assert(
  ordRecent.indexOf("@ROM.8.1") < ordRecent.indexOf("@PSA.23.1") &&
    ordRecent.indexOf("@PSA.23.1") < ordRecent.indexOf("@GEN.1.1"),
  "recent order: Mar > Feb > Jan",
);
const mockCommits = [
  { timestampSec: 1000, source: "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"First\"\n" },
  { timestampSec: 2000, source: "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"First\"\n\n@PSA.23.1\n  note \"Second\"\n" },
  {
    timestampSec: 3000,
    source: "v11n eng\nby human:dylan\n\n@ROM.8.1\n  note \"First\"\n\n@PSA.23.1\n  note \"Second — edited\"\n\n@GEN.1.1\n  note \"Third\"\n",
  },
];
const ordAdded = orderDocument(unorderedSrc, "date-added", mockCommits);
assert(
  ordAdded.indexOf("@ROM.8.1") < ordAdded.indexOf("@PSA.23.1") &&
    ordAdded.indexOf("@PSA.23.1") < ordAdded.indexOf("@GEN.1.1"),
  "date-added uses commit first-seen order (ROM -> PSA -> GEN)",
);
const ordModified = orderDocument(unorderedSrc, "date-modified", mockCommits);
assert(
  ordModified.indexOf("@ROM.8.1") > ordModified.indexOf("@PSA.23.1") &&
    ordModified.indexOf("@ROM.8.1") > ordModified.indexOf("@GEN.1.1"),
  "date-modified places untouched older ROM.8.1 last",
);

console.log(`ALL CONFORMANCE VECTORS + ROUND-TRIP ASSERTIONS PASSED (${checks} checks).`);
