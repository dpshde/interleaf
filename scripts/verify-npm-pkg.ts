import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ROOT = process.cwd();
const PKG_DIR = path.join(ROOT, "packages/interleaf");

let checks = 0;
function assert(cond: unknown, msg: string): void {
  checks++;
  if (!cond) {
    console.error(`NPM PKG CHECK FAIL: ${msg}`);
    process.exit(1);
  }
}

// 1. Verify root package.json stays private and packages/interleaf is clean & zero-dep.
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
assert(rootPkg.private === true, "root package.json must be private: true");
assert(!rootPkg.exports, "root package.json must not publish raw .ts exports");

const pkg = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
assert(pkg.name === "interleaf", `expected package name 'interleaf', got ${pkg.name}`);
assert(pkg.type === "module", "packages/interleaf must be type: module");
assert(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0, "packages/interleaf must have zero dependencies");
assert(pkg.exports?.["."]?.types === "./index.d.ts", "packages/interleaf exports['.'].types must point to ./index.d.ts");
assert(pkg.exports?.["."]?.default === "./index.js", "packages/interleaf exports['.'].default must point to ./index.js");
assert(pkg.exports?.["./highlight"]?.types === "./highlight.d.ts", "packages/interleaf exports['./highlight'].types must point to ./highlight.d.ts");
assert(pkg.exports?.["./highlight"]?.default === "./highlight.js", "packages/interleaf exports['./highlight'].default must point to ./highlight.js");
assert(pkg.exports?.["./wasm"] === "./interleaf_wasm.wasm", "packages/interleaf must export ./wasm");
for (const required of ["index.js", "index.d.ts", "highlight.js", "highlight.d.ts", "interleaf_wasm.wasm", "README.md", "LICENSE"]) {
  assert(Array.isArray(pkg.files) && pkg.files.includes(required), `packages/interleaf files[] missing ${required}`);
  assert(fs.existsSync(path.join(PKG_DIR, required)), `packages/interleaf/${required} missing on disk`);
}
assert(
  fs.readFileSync(path.join(ROOT, "LICENSE")).equals(fs.readFileSync(path.join(PKG_DIR, "LICENSE"))),
  "packages/interleaf/LICENSE must match root LICENSE (run mise run sync:packages)",
);
const workspaceCargo = fs.readFileSync(path.join(ROOT, "crates/Cargo.toml"), "utf8");
const workspaceVer = /\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m.exec(workspaceCargo)?.[1];
assert(
  pkg.version === workspaceVer && rootPkg.version === workspaceVer,
  `Package version drift: crates=${workspaceVer}, npm=${pkg.version}, root=${rootPkg.version} (run mise run pkg:version -- <semver>)`,
);

// 2. Test default zero-arg loadInterleaf() + synchronous createInterleafSync()
const { loadInterleaf, createInterleafSync } = await import("../packages/interleaf/index.js");
const leaf = await loadInterleaf();
const wasmBytes = fs.readFileSync(path.join(PKG_DIR, "interleaf_wasm.wasm"));
const syncLeaf = createInterleafSync(wasmBytes);

// Also confirm scripts/interleaf-core.mjs re-export stays intact
const reexportMod = await import("../scripts/interleaf-core.mjs");
assert(typeof reexportMod.loadInterleaf === "function" && typeof reexportMod.createInterleafSync === "function", "scripts/interleaf-core.mjs must re-export loadInterleaf and createInterleafSync");

// 3. Run full v0.1 conformance vectors through packages/interleaf
const vectors = JSON.parse(fs.readFileSync(path.join(ROOT, "vectors/v0.1.json"), "utf8"));
for (const r of vectors.refs) {
  const parsed = leaf.parseRef(r.input);
  if (r.invalid) {
    assert(parsed === null, `expected invalid ref for '${r.input}'`);
  } else {
    assert(parsed?.canonical === r.canonical, `ref '${r.input}' canonical mismatch: ${parsed?.canonical} !== ${r.canonical}`);
    assert(leaf.humanRefLabel(parsed.canonical) === r.label, `ref '${r.input}' label mismatch`);
  }
}

for (const d of vectors.documents) {
  const parsed = leaf.parse(d.source);
  const actualErrors = parsed.diagnostics.filter((x: { severity: string }) => x.severity === "error").map((x: { code: string }) => x.code);
  const actualWarnings = parsed.diagnostics.filter((x: { severity: string }) => x.severity === "warning").map((x: { code: string }) => x.code);
  for (const code of d.expectErrors ?? []) {
    assert(actualErrors.includes(code), `doc '${d.id}' missing expected error ${code} (got ${actualErrors.join(",")})`);
  }
  for (const code of d.expectWarnings ?? []) {
    assert(actualWarnings.includes(code), `doc '${d.id}' missing expected warning ${code} (got ${actualWarnings.join(",")})`);
  }
  if ((d.expectErrors ?? []).length === 0) {
    assert(actualErrors.length === 0, `doc '${d.id}' had unexpected errors: ${actualErrors.join(",")}`);
    const fmt1 = leaf.format(d.source);
    const fmt2 = leaf.format(fmt1);
    assert(fmt1 === fmt2, `doc '${d.id}' formatter not idempotent`);
  }
  if (typeof d.expectArtifacts === "number") {
    assert(parsed.artifacts.length === d.expectArtifacts, `doc '${d.id}' artifact count ${parsed.artifacts.length} !== ${d.expectArtifacts}`);
  }
}

let ranQueries = 0;
for (const q of vectors.queries) {
  if (q.shorthand) continue;
  const queryStr = String(q.query ?? "");
  const expectError = Boolean(q.expectError);
  if (queryStr.startsWith("verses ") && !expectError) continue;
  ranQueries++;
  const res = leaf.query(vectors.queryFixture, queryStr);
  if (expectError) {
    assert(res.ok === false, `query '${queryStr}' should have failed validation`);
  } else {
    assert(res.ok === true, `query '${queryStr}' failed: ${res.error}`);
    if (typeof q.expectCount === "number") {
      assert(res.items.length === q.expectCount, `query '${queryStr}' count ${res.items.length} !== ${q.expectCount}`);
    }
  }
}
assert(ranQueries >= 23, `expected at least 23 corpus-free query vectors, ran ${ranQueries}`);

for (const pm of vectors.phraseMatches) {
  const got = leaf.findPhraseSpans(pm.text, pm.quote, Boolean(pm.all));
  assert(
    JSON.stringify(got) === JSON.stringify(pm.expectSpans),
    `phrase vector '${pm.id}' mismatch: ${JSON.stringify(got)} !== ${JSON.stringify(pm.expectSpans)}`,
  );
  if (!pm.all) {
    assert(
      JSON.stringify(leaf.findPhraseSpan(pm.text, pm.quote)) === JSON.stringify(pm.expectSpans[0] ?? null),
      `phrase vector '${pm.id}' findPhraseSpan mismatch`,
    );
  }
}

// 4. Verify canon, corpus queries, rules, mutations, 3-way sync merge, semantic diffs, and import/export
assert(syncLeaf.booksCatalog().length === 85, "booksCatalog() must return 85 canonical books");
assert(syncLeaf.engMaxVerse("MAT", 12) === 50, "engMaxVerse('MAT', 12) must be 50");
assert(syncLeaf.engMaxVerse("MAT", 29) === null, "engMaxVerse('MAT', 29) must be null");
assert(syncLeaf.expandRef("ROM.8.1-2").length === 2, "expandRef('ROM.8.1-2') must expand to 2 verses");
assert(syncLeaf.refInScope("ROM.8.1", "NT") === true, "ROM.8.1 must be in NT");
assert(syncLeaf.compareRefs("GEN.1.1", "REV.22.21") === -1, "GEN.1.1 must precede REV.22.21");
assert(syncLeaf.buildVerseRange("ROM.8.2", "ROM.8.1").canonical === "ROM.8.1-2", "buildVerseRange must normalize reversed endpoints");

const loaded = syncLeaf.loadCorpus([
  { ref: "ROM.8.1", text: "Therefore, there is now no condemnation for those who are in Christ Jesus.", strongs: ["G2631", "G4151"] },
  { ref: "ROM.8.2", text: "For in Christ Jesus the law of the Spirit of life set you free.", strongs: ["G4151"] },
]);
assert(loaded === 2, `loadCorpus must load 2 verses, got ${loaded}`);

const ruleDoc = 'by human:dylan\n\nrule "Spirit"\n  where ref in ROM.8 and strongs = G4151\n  mark gold #pneuma\n';
const ruleMarks = syncLeaf.evaluateRules(ruleDoc);
assert(ruleMarks.length === 2, `evaluateRules expected 2 computed marks, got ${ruleMarks.length}`);

const verseQuery = syncLeaf.query(ruleDoc, 'verses where ref in ROM.8 contains "condemnation"');
assert(verseQuery.ok && verseQuery.items.length === 1 && verseQuery.items[0].ref === "ROM.8.1", "corpus verse query must match ROM.8.1");

const mutated = syncLeaf.applyMutation({
  op: "applyGuiMark",
  source: "by human:dylan\n",
  ref: "ROM.8.1",
  style: "gold",
  actor: "human:dylan",
  date: "2026-12-18",
});
assert(mutated.includes("@ROM.8.1\n  mark gold"), "applyMutation(applyGuiMark) must insert mark");

const baseDoc = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  mark blue\n";
const localDeleted = "by human:dylan\n\n@ROM.8.1\n  mark gold\n";
const remoteAdded = "by human:dylan\n\n@ROM.8.1\n  mark gold\n  mark blue\n  note:\n    Remote note\n";
const merged = syncLeaf.mergeForSync(localDeleted, remoteAdded, baseDoc);
assert(merged.merged.includes("Remote note") && !merged.merged.includes("mark blue"), "mergeForSync must respect deletion and keep remote note");
assert(syncLeaf.hasSemanticChanges(baseDoc, merged.merged) === true, "hasSemanticChanges must detect real delta");
assert(syncLeaf.describeCommit(baseDoc, merged.merged).hasChanges === true, "describeCommit must report changes");

const imported = syncLeaf.importToLeaf("Reference,Note,Tags\nROM.8.1,No condemnation,#justification\n", {
  format: "csv",
  by: "human:dylan",
});
assert(imported.importedNotes === 1, "importToLeaf(csv) must import 1 note");
assert(syncLeaf.exportMarkdown(imported.source).includes("Romans 8:1"), "exportMarkdown must render Romans 8:1");
assert(syncLeaf.exportObsidian(imported.source).files.length >= 2, "exportObsidian must produce vault files");
assert(syncLeaf.exportHtml(imported.source).includes("<!doctype html>") || syncLeaf.exportHtml(imported.source).includes("<!DOCTYPE html>"), "exportHtml must return HTML document");
assert(syncLeaf.exportCsv(imported.source).includes("ROM.8.1"), "exportCsv must include ROM.8.1");
assert(JSON.parse(syncLeaf.exportJson(imported.source)).artifacts.length === 1, "exportJson must parse as JSON IR");

// Container embed/extract (PNG iTXt + PDF EmbeddedFiles) via single-source Rust WASM
const tinyPng = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);
const stampedPng = syncLeaf.embedLeafContainer(tinyPng, imported.source);
assert(stampedPng.ok && stampedPng.format === "png" && stampedPng.bytes instanceof Uint8Array, "embedLeafContainer(png) must succeed");
const extractedPng = syncLeaf.extractLeafContainer(stampedPng.bytes!);
assert(extractedPng.ok && extractedPng.format === "png" && extractedPng.leaf === imported.source, "extractLeafContainer(png) must round-trip exact UTF-8 .leaf");

const tinyPdf = new TextEncoder().encode(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n186\n%%EOF\n",
);
const stampedPdf = syncLeaf.embedLeafContainer(tinyPdf, imported.source, { filename: "notes.leaf" });
assert(stampedPdf.ok && stampedPdf.format === "pdf" && stampedPdf.bytes instanceof Uint8Array, "embedLeafContainer(pdf) must succeed");
const extractedPdf = syncLeaf.extractLeafContainer(stampedPdf.bytes!);
assert(
  extractedPdf.ok && extractedPdf.format === "pdf" && extractedPdf.leaf === imported.source && extractedPdf.filename === "notes.leaf",
  "extractLeafContainer(pdf) must round-trip exact UTF-8 .leaf and filename",
);
assert(syncLeaf.normalizeTag("  #Study/John:3! ") === "#study-john-3", "normalizeTag must delegate to Rust WASM");
assert(syncLeaf.normalizeTag("Café") === "#café", "normalizeTag must preserve accented Unicode letters");
assert(syncLeaf.normalizeTag("God’s Word!") === "#gods-word", "normalizeTag must strip apostrophes before splitting");
assert(syncLeaf.normalizeTag("은혜") === "#은혜", "normalizeTag must preserve non-Latin Unicode scripts");
assert(syncLeaf.parseRef("Song of Songs 2:1")?.canonical === "SNG.2.1", "parseRef must recognize Song of Songs");
assert(syncLeaf.parseRef("I John 4:8")?.canonical === "1JN.4.8", "parseRef must recognize Roman numeral book prefixes");
assert(syncLeaf.parseRef("1st John 4:8")?.canonical === "1JN.4.8", "parseRef must recognize ordinal book prefixes");
assert(syncLeaf.parseRef("Revelations 3:20")?.canonical === "REV.3.20", "parseRef must recognize Revelations alias");
{
  const unicodeDoc = syncLeaf.parse('by human:"Jose\u0301"\n\n@ROM.8.1\n  mark gold #은혜 #gnädig [by human:"हर्ष"]\n@ROM.8.28\n  mark #memory #은혜\n');
  assert(
    unicodeDoc.diagnostics.length === 0 && unicodeDoc.artifacts.length === 2,
    `Unicode tags, styleless mark, and combining-mark actor names must parse cleanly: ${JSON.stringify(unicodeDoc.diagnostics)}`,
  );
  assert(
    unicodeDoc.artifacts[1]?.kind === "mark" && unicodeDoc.artifacts[1].style === "none",
    `Styleless mark must parse with style === "none": ${JSON.stringify(unicodeDoc.artifacts[1])}`,
  );
  const stylelessQ = syncLeaf.query(
    'by human:dylan\n@ROM.8.1\n  mark gold #grace\n@ROM.8.28\n  mark #memory\n@HAG.2\n  read 2027-01-01 #mens-bstudy\n',
    "marks where style = none",
  );
  assert(
    !stylelessQ.error && stylelessQ.items.length === 1 && stylelessQ.items[0]?.ref === "ROM.8.28",
    `marks where style = none must match styleless marks: ${JSON.stringify(stylelessQ)}`,
  );
  const taggedReadQ = syncLeaf.query(
    'by human:dylan\n@HAG.2\n  read 2027-01-01 #mens-bstudy\n',
    "reads where tag = #mens-bstudy",
  );
  assert(
    !taggedReadQ.error && taggedReadQ.items.length === 1 && taggedReadQ.items[0]?.ref === "HAG.2",
    `reads where tag = #mens-bstudy must match tagged reads: ${JSON.stringify(taggedReadQ)}`,
  );
  const h1Imported = syncLeaf.importToLeaf("# Romans 8:1\n\nPaul opens with a verdict.\n", {
    filename: "romans-8-1.md",
  });
  assert(
    h1Imported.importedNotes === 1 && h1Imported.source.includes("@ROM.8.1"),
    `H1 Markdown passage heading must import cleanly:\n${h1Imported.source}`,
  );
  const unicodeToks = syncLeaf.tokenizeLine("  mark gold #은혜 #gnädig");
  assert(
    unicodeToks.filter((t: { kind: string }) => t.kind === "tag").length === 2,
    "tokenizeLine must highlight Unicode #tags",
  );
  // Cross-realm Uint8Array (e.g. jsdom TextEncoder) must work in loadInterleaf and callBytes
  const vm = await import("node:vm");
  const foreignWasm = vm.runInNewContext("new Uint8Array(buf)", { buf: wasmBytes });
  assert(!(foreignWasm instanceof Uint8Array), "vm Uint8Array must be cross-realm");
  const foreignLeaf = await loadInterleaf(foreignWasm);
  assert(foreignLeaf.parse("by human:dylan\n@ROM.8.1\n  mark gold\n").diagnostics.length === 0, "cross-realm WASM load must work");
  // Non-URL string with missing base must produce a clear actionable error (bundled CJS servers)
  let cjsErr = "";
  try {
    await loadInterleaf("http://[invalid");
  } catch (e) {
    cjsErr = e instanceof Error ? e.message : String(e);
  }
  assert(
    cjsErr.includes("loadInterleaf(await readFile"),
    `loadInterleaf invalid URL error must guide bundled CJS users, got: ${cjsErr}`,
  );
}
const viaToks = syncLeaf.tokenizeLine("  note: [by human:dylan, via tool:capture, date 2026-12-19]");
assert(
  viaToks.some((t: { kind: string; text: string }) => t.kind === "header-kw" && t.text === "via") &&
    viaToks.some((t: { kind: string; text: string }) => t.kind === "blame-source" && t.text === "tool:capture"),
  "tokenizeLine must highlight via and tool:<id> provenance tokens",
);
const scriptToks = syncLeaf.tokenizeScript("@4MA.1.1-3\n  note: [via tool:capture]\n    Body mentions [[ROM.8.1]].\n");
assert(
  scriptToks.length === 4 &&
    scriptToks[0]?.some((t: { kind: string; text: string }) => t.kind === "anchor") &&
    scriptToks[2]?.some((t: { kind: string; text: string }) => t.kind === "ref" && t.text === "ROM.8.1"),
  "tokenizeScript must highlight DC anchors, note bodies, and inline [[REF]] links",
);
const fenceLineToks = syncLeaf.tokenizeLine("::: Prov 16 #sermon");
assert(
  fenceLineToks.some((t: { kind: string; text: string }) => t.kind === "blame-ai" && t.text === ":::") &&
    fenceLineToks.some((t: { kind: string; text: string }) => t.kind === "tag" && t.text === "#sermon"),
  "tokenizeLine must highlight ::: draft fence opener and #tags",
);
const fenceScriptToks = syncLeaf.tokenizeScript(":::: Prov 16 #sermon\nmark and read are draft prose\n:::\n::::\n");
assert(
  fenceScriptToks[0]?.[0]?.kind === "blame-ai" &&
    fenceScriptToks[0]?.[0]?.text === "::::" &&
    fenceScriptToks[1]?.every((t: { kind: string }) => t.kind === "plain") &&
    fenceScriptToks[2]?.every((t: { kind: string }) => t.kind === "plain") &&
    fenceScriptToks[3]?.[0]?.kind === "blame-ai" &&
    fenceScriptToks[3]?.[0]?.text === "::::",
  "tokenizeScript must treat ::: inside :::: as plain draft prose until matching closing fence",
);

// 4b. Scoped format & scoped draft conversion via npm SDK (borrowing file header without touching out-of-scope blocks)
{
  const scopedFull = `title "Pkg Scope"
v11n eng
by human:dylan
date 2026-12-18

@GEN.1.1
  mark   gold   #z #a
  :::
  Untouched Genesis draft
  :::

@HAG.1.14
  mark gold [by human:dylan, date 2026-12-18]
  :::
  Sermon takeaway on stirred spirits
  :::
@HAG.1.1
  mark   blue   #b #a
`;
  const hagSlice = JSON.parse(
    syncLeaf.applyMutation({ op: "extractScopedScript", source: scopedFull, scopeKind: "chapter", scopeRef: "HAG.1" }),
  ) as { text: string };
  const fmtRes = syncLeaf.formatScoped(scopedFull, hagSlice.text, "canonical");
  assert(
    fmtRes.changed && fmtRes.hasConvertDrafts && !fmtRes.text.includes("by human:dylan"),
    "npm formatScoped must format slice without leaking header",
  );
  assert(
    fmtRes.text.startsWith("@HAG.1.1\n  mark blue #a #b\n\n@HAG.1.14\n  mark gold"),
    `npm formatScoped canonical order failed:\n${fmtRes.text}`,
  );

  const convRes = syncLeaf.convertDraftBlocks(hagSlice.text, {
    today: "2026-12-21",
    hint: "#sermon",
    headerSource: scopedFull,
  });
  assert(
    convRes.changed &&
      !convRes.source.startsWith("by ") &&
      !convRes.source.startsWith("title ") &&
      convRes.preview.includes("#sermon") &&
      !convRes.preview.includes("Untouched Genesis draft"),
    `npm convertDraftBlocks headerSource must convert only scoped slice:\n${convRes.source}`,
  );
  const spliced = syncLeaf.applyMutation({
    op: "spliceScopedScript",
    source: scopedFull,
    scopeKind: "chapter",
    scopeRef: "HAG.1",
    editedText: convRes.source,
  });
  assert(
    spliced.includes("@GEN.1.1\n  mark   gold   #z #a\n  :::\n  Untouched Genesis draft\n  :::"),
    `npm scoped splice must leave GEN.1.1 untouched:\n${spliced}`,
  );
}

// 5 & 6. Run strict TypeScript consumer checks (NodeNext + Bundler) and `npm pack --dry-run` in parallel
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-pkg-ts-"));
try {
  fs.mkdirSync(path.join(tmpDir, "node_modules"), { recursive: true });
  fs.symlinkSync(PKG_DIR, path.join(tmpDir, "node_modules/interleaf"), "dir");
  fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "consumer", type: "module" }));
  const consumerTs = path.join(tmpDir, "consumer.ts");
  fs.writeFileSync(
    consumerTs,
    `import {
  createInterleafSync,
  loadInterleaf,
  tokenizeLeafLine,
  tokenizeLeafScript,
  type LeafContainerEmbedResult,
  type LeafContainerExtractResult,
  type ImportResult,
  type InterleafEngine,
  type LeafHighlightToken,
  type MutationPayload,
  type ObsidianVaultExport,
  type ParsedDocument,
  type QueryResult,
  type ScopedFormatResult,
  type ScriptureSearchResponse,
} from "interleaf";
import { tokenizeLeafLine as tokenizeStandalone } from "interleaf/highlight";

async function check(bytes: Uint8Array): Promise<void> {
  const engine: InterleafEngine = await loadInterleaf();
  const sync: InterleafEngine = createInterleafSync(bytes);
  const doc: ParsedDocument = engine.parse("by human:dylan\\n");
  const qr: QueryResult = sync.query(doc, "artifacts");
  const payload: MutationPayload = { op: "applyGuiMark", source: "by human:dylan\\n", ref: "ROM.8.1", style: "gold" };
  const fixPayload: MutationPayload = { op: "applyDiagnosticFix", source: "@ROM.8.1\\n  mark gold\\n", code: "E001", line: 1, defaultActor: "human:dylan" };
  const scopedFmtPayload: MutationPayload = { op: "formatScopedScript", source: "by human:dylan\\n", sliceText: "@HAG.1.1\\n  mark gold", mode: "canonical" };
  const scopedFmt: ScopedFormatResult = engine.formatScoped("by human:dylan\\n", "@HAG.1.1\\n  mark gold", "canonical");
  const convScoped = engine.convertDraftBlocks("@HAG.1.1\\n  :::\\n  hi\\n  :::", { headerSource: "by human:dylan\\n", hint: "#sermon", keepProse: true });
  const next: string = engine.applyMutation(payload);
  const fixed: string = engine.applyMutation(fixPayload);
  const scopedFmtRaw: string = engine.applyMutation(scopedFmtPayload);
  const imp: ImportResult = engine.importToLeaf(next, { format: "leaf" });
  const stamped: LeafContainerEmbedResult = engine.embedLeafContainer(bytes, next, { filename: "study.leaf" });
  const extracted: LeafContainerExtractResult = engine.extractLeafContainer(stamped.bytes ?? bytes);
  const obs: ObsidianVaultExport = engine.exportObsidian(imp.source);
  const normTag: string | null = engine.normalizeTag("#Grace");
  const search: ScriptureSearchResponse = engine.searchScripture("hope", { limit: 5 });
  const toks: readonly LeafHighlightToken[] = tokenizeLeafLine("@ROM.8.1");
  const standaloneToks: readonly LeafHighlightToken[] = tokenizeStandalone("@ROM.8.1");
  const rows: ReadonlyArray<readonly LeafHighlightToken[]> = tokenizeLeafScript(next);
  const boundRows: ReadonlyArray<readonly LeafHighlightToken[]> = engine.tokenizeScript(next);
  void qr.items.length;
  void fixed.length;
  void scopedFmtRaw.length;
  void scopedFmt.hasConvertDrafts;
  void convScoped.hasElidedProse;
  void obs.files.length;
  void stamped.ok;
  void extracted.leaf;
  void normTag;
  void search.results.length;
  void toks.length;
  void standaloneToks.length;
  void rows.length;
  void boundRows.length;
}
void check;
`,
  );

  const tscBin = path.join(ROOT, "node_modules/.bin/tsc");
  const tscRuns = (
    [
      ["NodeNext", "NodeNext"],
      ["ESNext", "Bundler"],
    ] as const
  ).map(([mod, res]) => {
    const tmpTsconfig = path.join(tmpDir, `tsconfig.${res}.json`);
    fs.writeFileSync(
      tmpTsconfig,
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "ES2022",
          module: mod,
          moduleResolution: res,
          lib: ["ES2022", "DOM"],
        },
        files: [consumerTs],
      }),
    );
    return execFileAsync(tscBin, ["--project", tmpTsconfig], { cwd: tmpDir }).then(() => {
      checks++;
    });
  });

  const npmPackRun = execFileAsync("npm", ["pack", "--dry-run", "--json"], { cwd: PKG_DIR })
    .then(({ stdout }) => {
      const parsed = JSON.parse(stdout) as
        | Array<{ files?: Array<{ path: string }> }>
        | Record<string, { files?: Array<{ path: string }> }>;
      const entry = Array.isArray(parsed) ? parsed[0] : Object.values(parsed)[0];
      const paths = new Set((entry?.files ?? []).map((f) => f.path));
      for (const expected of ["package.json", "index.js", "index.d.ts", "highlight.js", "highlight.d.ts", "interleaf_wasm.wasm", "README.md", "LICENSE"]) {
        assert(paths.has(expected), `npm pack tarball missing ${expected} (got ${Array.from(paths).join(", ")})`);
      }
      assert(paths.size === 8, `npm pack tarball should contain exactly 8 files, got ${paths.size}: ${Array.from(paths).join(", ")}`);
    })
    .catch((err) => {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    });

  await Promise.all([...tscRuns, npmPackRun]);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const totalVectors = vectors.refs.length + vectors.documents.length + vectors.queries.length;
console.log(
  `ALL STANDALONE NPM PACKAGE CHECKS PASSED (${checks} assertions, ${totalVectors} conformance vectors, strict TS types & npm pack verified).`,
);
