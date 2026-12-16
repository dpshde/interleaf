import fs from "fs";
import { expandRefToVerses, humanRefLabel, parseRef } from "../src/core/bible";
import {
  applyGuiMarkToSource,
  applyGuiPhraseMarkToSource,
  applyGuiReadToSource,
  deleteLinesFromSource,
  evaluateQuery,
  evaluateRules,
  formatDocument,
  liftShorthandToQuery,
  parseDocument,
  parseQueryParts,
  passageTouchHistory,
  updateNoteLinesInSource,
  verifyLineInSource,
} from "../src/core/lang";
import { PRESETS } from "../src/core/presets";
import { demoStudyProvider } from "../src/demo-provider";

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

// 3. Query & shorthand vectors
const baseDoc = parseDocument(PRESETS[0].source);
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

console.log(`ALL CONFORMANCE VECTORS + ROUND-TRIP ASSERTIONS PASSED (${checks} checks).`);
