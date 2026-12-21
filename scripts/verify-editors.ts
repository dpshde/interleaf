import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterleafSync } from "../packages/interleaf/index.js";
import {
  applyStudyDraft,
  computeSmartEnterIndent,
  createNewLeafSource,
  displayActor,
  isBlankIndentedLine,
  isEmptyBlockBodyLine,
  normalizeActorSetting,
  parseTagList,
  tryDiagnosticFix,
} from "../editors/obsidian/src/engine.js";
import {
  DEFAULT_REMOTE_ORIGIN,
  OBSIDIAN_OAUTH_CLIENT_ID,
  OBSIDIAN_OAUTH_REDIRECT_URI,
  buildObsidianAuthorizeUrl,
  normalizeRemoteOrigin,
  reconcileRemoteLeafText,
} from "../editors/obsidian/src/remote-sync-core.js";

const ROOT = process.cwd();
let checks = 0;

function assert(cond: unknown, msg: string): void {
  checks++;
  if (!cond) {
    console.error(`EDITOR CHECK FAIL: ${msg}`);
    process.exit(1);
  }
}

function sha256(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function run(cmd: string, args: string[], cwd = ROOT): void {
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
}

// 1. Validate shared TextMate grammar + editor manifests are valid JSON and version-aligned
const rootVer = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version as string;
const grammarPath = path.join(ROOT, "editors/interleaf.tmLanguage.json");
const grammar = JSON.parse(fs.readFileSync(grammarPath, "utf8")) as { scopeName?: string; fileTypes?: string[] };
assert(grammar.scopeName === "source.interleaf", "editors/interleaf.tmLanguage.json scopeName must be source.interleaf");
assert(Array.isArray(grammar.fileTypes) && grammar.fileTypes.includes("leaf"), "grammar must register .leaf fileTypes");

const vscodePkg = JSON.parse(fs.readFileSync(path.join(ROOT, "editors/vscode/package.json"), "utf8")) as { version?: string };
const obsManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "editors/obsidian/manifest.json"), "utf8")) as { version?: string };
const obsPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "editors/obsidian/package.json"), "utf8")) as { version?: string };
assert(vscodePkg.version === rootVer, `editors/vscode/package.json (${vscodePkg.version}) != root package.json (${rootVer})`);
assert(obsManifest.version === rootVer, `editors/obsidian/manifest.json (${obsManifest.version}) != root package.json (${rootVer})`);
assert(obsPkg.version === rootVer, `editors/obsidian/package.json (${obsPkg.version}) != root package.json (${rootVer})`);

// 2. Single-source anti-drift: no duplicated canon/v11n tables or parser logic inside editor extensions,
//    and zero Node-only imports in mobile-compatible Obsidian sources.
const obsSrcDir = path.join(ROOT, "editors/obsidian/src");
const obsTsFiles = fs
  .readdirSync(obsSrcDir)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))
  .map((f) => path.join("editors/obsidian/src", f));
assert(obsTsFiles.length >= 5, `expected modular Obsidian TS sources, found ${obsTsFiles.length}`);

for (const rel of ["editors/vscode/src/extension.ts", ...obsTsFiles]) {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  for (const forbidden of ["RAW_BOOKS", "Wisdom of Solomon", "eng_verse_counts", "parseRefUncached"]) {
    assert(!src.includes(forbidden), `${rel} must not duplicate Rust core symbol '${forbidden}'`);
  }
  if (rel.startsWith("editors/obsidian/")) {
    assert(!/from\s+["']node:/.test(src), `${rel} must not import node:* builtins (isDesktopOnly: false)`);
  }
}

// 3. Strict TypeScript typecheck + deterministic builds for VS Code & Obsidian
const tscBin = path.join(ROOT, "node_modules/.bin/tsc");
run(tscBin, ["-p", path.join(ROOT, "editors/vscode/tsconfig.json"), "--noEmit"]);
run(tscBin, ["-p", path.join(ROOT, "editors/obsidian/tsconfig.json"), "--noEmit"]);
run("node", [path.join(ROOT, "editors/vscode/build.mjs")]);
run("node", [path.join(ROOT, "editors/obsidian/build.mjs")]);

// 4. Verify single-source WASM, grammar, and LICENSE parity across built editor bundles
const canonicalWasmHash = sha256(path.join(ROOT, "src/core/interleaf_wasm.wasm"));
const canonicalGrammarHash = sha256(grammarPath);
const canonicalLicenseHash = sha256(path.join(ROOT, "LICENSE"));

assert(
  sha256(path.join(ROOT, "editors/vscode/dist/interleaf_wasm.wasm")) === canonicalWasmHash,
  "editors/vscode/dist/interleaf_wasm.wasm drifted from src/core/interleaf_wasm.wasm",
);
assert(
  sha256(path.join(ROOT, "editors/vscode/syntaxes/interleaf.tmLanguage.json")) === canonicalGrammarHash,
  "editors/vscode/syntaxes/interleaf.tmLanguage.json drifted from editors/interleaf.tmLanguage.json",
);
assert(
  sha256(path.join(ROOT, "editors/vscode/LICENSE")) === canonicalLicenseHash,
  "editors/vscode/LICENSE drifted from root LICENSE",
);
assert(
  sha256(path.join(ROOT, "editors/obsidian/dist/interleaf_wasm.wasm")) === canonicalWasmHash,
  "editors/obsidian/dist/interleaf_wasm.wasm drifted from src/core/interleaf_wasm.wasm",
);
assert(
  sha256(path.join(ROOT, "editors/obsidian/dist/LICENSE")) === canonicalLicenseHash,
  "editors/obsidian/dist/LICENSE drifted from root LICENSE",
);

// 5. Verify Obsidian CJS bundle has zero raw import.meta tokens, zero Bible-reader network bloat, & embeds WASM fallback
const obsBundlePath = path.join(ROOT, "editors/obsidian/dist/main.js");
const obsBundle = fs.readFileSync(obsBundlePath, "utf8");
assert(!/\bimport\.meta\b/.test(obsBundle), "editors/obsidian/dist/main.js must not contain raw import.meta");
assert(!obsBundle.includes("bible.helloao.org"), "Obsidian plugin must stay an offline annotation viewer (no Bible-reader API fetches)");
assert(obsBundle.includes("__INTERLEAF_WASM_GZ_B64__"), "Obsidian bundle must embed gzipped WASM fallback");

// 6. Verify Obsidian read/write engine helpers end-to-end against single-source WASM
const engine = createInterleafSync(fs.readFileSync(path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm")));

assert(normalizeActorSetting(engine, "Dylan Shade") === "human:Dylan Shade", "actor normalization failed");
assert(normalizeActorSetting(engine, "ai:claude-sonnet-4") === "ai:claude-sonnet-4", "ai actor preservation failed");
assert(displayActor("human:dylan") === "dylan", "human actor UI display must omit human: prefix");
assert(displayActor('human:"Dylan Shade"') === "Dylan Shade", "quoted human actor UI display must unwrap quotes");
assert(displayActor("ai:gemini-4-neon") === "ai:gemini-4-neon", "AI actor UI display must keep ai: prefix");
assert(parseTagList(engine, "grace, #Spirit  #grace").join(",") === "#grace,#spirit", "tag list normalization failed");

const namedActorDoc = createNewLeafSource(engine, { title: "Spaced Author", actor: "Dylan Shade", date: "2026-12-21" });
assert(engine.parse(namedActorDoc).diagnostics.length === 0, "spaced human actor .leaf template must parse with 0 diagnostics");

let docSrc = createNewLeafSource(engine, { title: "Romans Study", actor: "human:dylan", date: "2026-12-21" });
assert(engine.parse(docSrc).diagnostics.length === 0, "new .leaf template must parse with 0 diagnostics");

const noteAdd = applyStudyDraft(
  engine,
  docSrc,
  {
    kind: "note",
    ref: "Romans 8:1-2",
    text: "- Forensic acquittal in Christ.\n- Answers [[ROM.5.16]].",
    tags: ["#justification"],
  },
  "human:dylan",
  "2026-12-21",
);
assert(noteAdd.added, "note draft must add artifact");
docSrc = noteAdd.source;

const markAdd = applyStudyDraft(
  engine,
  docSrc,
  {
    kind: "mark",
    ref: "ROM.8.1-2",
    style: "blue",
    quote: "no condemnation",
    tr: "BSB",
    tags: ["#justification"],
  },
  "human:dylan",
  "2026-12-21",
);
assert(markAdd.added, "mark draft must add artifact");
docSrc = markAdd.source;

const xrefAdd = applyStudyDraft(
  engine,
  docSrc,
  {
    kind: "xref",
    ref: "Romans 8:1",
    targetRef: "John 3:18",
    bidirectional: true,
    rel: "parallel",
  },
  "human:dylan",
  "2026-12-21",
);
assert(xrefAdd.added, "xref draft must add artifact");
docSrc = xrefAdd.source;

const readAdd = applyStudyDraft(
  engine,
  docSrc,
  {
    kind: "read",
    ref: "Romans 8",
    date: "2026-12-21",
    plan: "Church 2026",
  },
  "human:dylan",
  "2026-12-21",
);
assert(readAdd.added, "read draft must add artifact");
docSrc = readAdd.source;

const parsedWritten = engine.parse(docSrc);
assert(
  parsedWritten.diagnostics.length === 0,
  `written .leaf must parse cleanly, got ${JSON.stringify(parsedWritten.diagnostics)}`,
);
assert(parsedWritten.artifacts.length === 4, `expected 4 written artifacts, got ${parsedWritten.artifacts.length}`);

// Duplicate guard on note write
const dupNote = applyStudyDraft(
  engine,
  docSrc,
  {
    kind: "note",
    ref: "ROM.8.1-2",
    text: "- Forensic acquittal in Christ.\n- Answers [[ROM.5.16]].",
    tags: ["#justification"],
  },
  "human:dylan",
  "2026-12-21",
);
assert(!dupNote.added, "duplicate note draft should be deduplicated");

// Native Markdown pipeline check (`exportMarkdown` feeds Obsidian's `MarkdownRenderer.render`)
const exportedMd = engine.exportMarkdown(docSrc, {
  wikilinks: true,
  includeRules: true,
  includeFrontmatter: false,
});
assert(exportedMd.includes("# Romans Study"), "exportMarkdown must emit H1 title");
assert(exportedMd.includes("## Romans"), "exportMarkdown must emit H2 book hierarchy");
assert(exportedMd.includes("Romans 8:1–2"), "exportMarkdown must emit H3 passage hierarchy");
assert(exportedMd.includes("#justification"), "exportMarkdown must preserve native #tags");

// Diagnostic quick-fix helper
const missingV11n = 'title "Test"\nby human:dylan\n@ROM.8.1\n  mark gold\n';
const missingDiag = engine.parse(missingV11n).diagnostics[0];
if (missingDiag) {
  const fixed = tryDiagnosticFix(engine, missingV11n, missingDiag.code, missingDiag.line, "human:dylan");
  assert(fixed === null || engine.parse(fixed).diagnostics.length <= engine.parse(missingV11n).diagnostics.length, "diagnostic fix must not worsen diagnostics");
}

// Smart Enter after @REF / rule / chain / note: + IntelliSense chaining parity with Web & iOS
const enterRef = computeSmartEnterIndent("@ROM.8.1", "");
assert(enterRef.indent === "  " && enterRef.openIntelliSense, "Enter after @ROM.8.1 must smart-indent 2 spaces and open IntelliSense");
const enterRule = computeSmartEnterIndent('rule "Spirit"', "");
assert(enterRule.indent === "  " && enterRule.openIntelliSense, "Enter after rule header must smart-indent and open IntelliSense");
const enterChain = computeSmartEnterIndent('chain "Seed"', "");
assert(enterChain.indent === "  " && enterChain.openIntelliSense, "Enter after chain header must smart-indent and open IntelliSense");
const enterNote = computeSmartEnterIndent("  note:", "");
assert(enterNote.indent === "    " && !enterNote.openIntelliSense, "Enter after indented note: must indent to 4 spaces without hijacking prose");
const enterMidLine = computeSmartEnterIndent("@ROM.8", ".1");
assert(enterMidLine.indent === "" && !enterMidLine.openIntelliSense, "Mid-line Enter must not auto-indent block body");
assert(isEmptyBlockBodyLine("@ROM.8.1\n  ", 11), "Indented empty line directly under @ROM.8.1 must qualify for body IntelliSense");
assert(isEmptyBlockBodyLine("@ROM.8.1\n", 9), "Column-0 empty line directly under @ROM.8.1 must qualify for body IntelliSense");
assert(!isEmptyBlockBodyLine("@ROM.8.1\n  mark gold\n", 21), "Line beneath non-empty block must not auto-open body IntelliSense");
assert(
  isBlankIndentedLine("@HAG.1\n  note: [date 2026-12-21]\n    Testing\n  ", 46),
  "2-space sibling blank line after note: body must qualify as indented blank slot",
);
assert(
  !isBlankIndentedLine("@HAG.1\n  note: [date 2026-12-21]\n    Testing\n", 44),
  "Column-0 blank line must not qualify as indented blank slot",
);
const siblingAfterNote = engine.completeLeaf({
  mode: "script",
  text: "@HAG.1\n  note: [date 2026-12-21]\n    Testing\n  ",
  source: "@HAG.1\n  note: [date 2026-12-21]\n    Testing\n  ",
  cursor: 46,
  manual: false,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
});
assert(
  siblingAfterNote.context === "statement" &&
    siblingAfterNote.items.some((i) => i.label === "mark") &&
    siblingAfterNote.items.some((i) => i.label === "xref ->"),
  `Expected sibling statement IntelliSense after outdenting note: body, got ${JSON.stringify(siblingAfterNote)}`,
);

// Remote DO sync helpers (OAuth PKCE URL + Rust 3-way mergeForSync reconciliation)
assert(
  normalizeRemoteOrigin("account.route.bible/") === DEFAULT_REMOTE_ORIGIN,
  "normalizeRemoteOrigin must default to https and trim trailing slashes",
);
const authUrl = new URL(buildObsidianAuthorizeUrl(DEFAULT_REMOTE_ORIGIN, "chal_123", "state_456"));
assert(
  authUrl.origin === DEFAULT_REMOTE_ORIGIN &&
    authUrl.pathname === "/oauth/authorize" &&
    authUrl.searchParams.get("client_id") === OBSIDIAN_OAUTH_CLIENT_ID &&
    authUrl.searchParams.get("redirect_uri") === OBSIDIAN_OAUTH_REDIRECT_URI &&
    authUrl.searchParams.get("code_challenge_method") === "S256",
  `buildObsidianAuthorizeUrl mismatch: ${authUrl.toString()}`,
);

const syncBase = 'title "Study"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n';
const syncLocal = 'title "Study"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n  note "Obsidian note"\n';
const syncRemote = 'title "Study"\nv11n eng\nby human:dylan\n\n@ROM.8.1\n  mark gold\n\n@JHN.3.16\n  mark blue\n';

const pullOnlyDecision = reconcileRemoteLeafText(engine, {
  mode: "pull",
  localSource: syncLocal,
  remoteSource: syncRemote,
  baseSource: syncBase,
});
assert(
  pullOnlyDecision.writeLocal && !pullOnlyDecision.pushRemote && pullOnlyDecision.nextLocal === syncRemote,
  "Pull-only mode must mirror remote DO source without pushing local changes",
);

const twoWayDecision = reconcileRemoteLeafText(engine, {
  mode: "two-way",
  localSource: syncLocal,
  remoteSource: syncRemote,
  baseSource: syncBase,
});
assert(
  twoWayDecision.writeLocal &&
    twoWayDecision.pushRemote &&
    twoWayDecision.nextLocal.includes("Obsidian note") &&
    twoWayDecision.nextLocal.includes("@JHN.3.16"),
  `Two-way mode must 3-way merge Obsidian + route.bible edits cleanly via Rust mergeForSync:\n${twoWayDecision.nextLocal}`,
);

const fastForwardDecision = reconcileRemoteLeafText(engine, {
  mode: "two-way",
  localSource: syncBase,
  remoteSource: syncRemote,
  baseSource: syncBase,
});
assert(
  fastForwardDecision.writeLocal && !fastForwardDecision.pushRemote && fastForwardDecision.nextLocal === syncRemote,
  "Untouched local file matching baseSource must fast-forward without echoing a push",
);

const anchorRes = engine.completeLeaf({
  mode: "script",
  text: "@ROM.8.1",
  source: "@ROM.8.1",
  cursor: 8,
  manual: false,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
});
assert(
  anchorRes.context === "anchor" &&
    anchorRes.items[0]?.label === "ROM.8.1" &&
    anchorRes.items[0]?.insertText === "ROM.8.1\n  " &&
    anchorRes.items[0]?.chain === true,
  `Expected @ROM.8.1 completion to insert newline+indent and chain, got ${JSON.stringify(anchorRes.items[0])}`,
);
const stmtRes = engine.completeLeaf({
  mode: "script",
  text: "@ROM.8.1\n  ",
  source: "@ROM.8.1\n  ",
  cursor: 11,
  manual: true,
  activeActor: "human:dylan",
  todayIso: "2026-12-21",
});
assert(
  stmtRes.context === "statement" &&
    stmtRes.items.some((i) => i.label === "mark") &&
    stmtRes.items.some((i) => i.label === "note:") &&
    stmtRes.items.some((i) => i.label === "xref ->"),
  `Expected statement IntelliSense immediately after @ROM.8.1\\n  , got ${JSON.stringify(stmtRes)}`,
);

// 7. Smoke-test built Obsidian CJS bundle in real V8 (`node`) under a mocked Obsidian host,
//    verifying BOTH 4-file (`interleaf_wasm.wasm`) and 3-file (embedded gzipped WASM fallback) modes!
const smokeScript = `
const fs = require("node:fs");
const Module = require("node:module");
const CM_EXTERNALS = new Set([
  "@codemirror/autocomplete",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
]);
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "obsidian" || CM_EXTERNALS.has(request)) return request;
  return origResolve.call(this, request, ...rest);
};
for (const cm of CM_EXTERNALS) {
  require.cache[cm] = {
    id: cm,
    filename: cm,
    loaded: true,
    exports: {
      Annotation: { define: () => ({ of: (v) => v }) },
      EditorState: { tabSize: { of: () => ({}) }, create: () => ({}) },
      RangeSetBuilder: class {},
      Decoration: { none: {}, mark: () => ({}), line: () => ({}) },
      EditorView: class { static lineWrapping = {}; static updateListener = { of: () => ({}) }; },
      ViewPlugin: { fromClass: () => ({}) },
      highlightActiveLine: () => ({}),
      lineNumbers: () => ({}),
      keymap: { of: () => ({}) },
      defaultKeymap: [],
      historyKeymap: [],
      history: () => ({}),
      indentMore: () => true,
      indentLess: () => true,
      indentUnit: { of: () => ({}) },
      autocompletion: () => ({}),
      completionKeymap: [],
      acceptCompletion: () => true,
      startCompletion: () => true,
      completionStatus: () => null,
      linter: () => ({}),
      searchKeymap: [],
      highlightSelectionMatches: () => ({}),
    },
  };
}
class MockComponent {
  load() {}
  onload() {}
  unload() {}
  onunload() {}
  addChild(c) { return c; }
  registerEvent() {}
}
class MockBase extends MockComponent {
  constructor(app, manifest) { super(); this.app = app; this.manifest = manifest; }
}
const registered = { views: [], exts: [], blocks: [], commands: [], protocols: [] };
require.cache["obsidian"] = {
  id: "obsidian",
  filename: "obsidian",
  loaded: true,
  exports: {
    Component: MockComponent,
    MarkdownRenderChild: class extends MockComponent {},
    MarkdownRenderer: { render: async () => {} },
    Plugin: class extends MockBase {
      loadData() { return Promise.resolve({}); }
      saveData() { return Promise.resolve(); }
      addCommand(c) { registered.commands.push(c.id); return c; }
      addRibbonIcon() { return {}; }
      addStatusBarItem() {
        return {
          hidden: false,
          addClass() {},
          setText() {},
          setAttribute() {},
          addEventListener() {},
        };
      }
      addSettingTab() {}
      registerView(t) { registered.views.push(t); }
      registerExtensions(exts, t) { registered.exts.push([exts, t]); }
      registerObsidianProtocolHandler(action) { registered.protocols.push(action); }
      registerMarkdownCodeBlockProcessor(lang) { registered.blocks.push(lang); }
    },
    TextFileView: class extends MockComponent {},
    MarkdownView: class extends MockComponent {},
    WorkspaceLeaf: class {},
    Modal: class {},
    PluginSettingTab: class {},
    Setting: class {},
    Notice: class {},
    Menu: class {},
    TFile: class {},
    TFolder: class {},
    setIcon() {},
    normalizePath: (p) => p.replace(/\\\\/g, "/").replace(/\\/+/g, "/").replace(/^\\/|\\/$/g, ""),
  },
};
const obsExports = require(process.argv[1]);
if (typeof obsExports.default !== "function") {
  throw new Error("Obsidian dist/main.js must export default Plugin class");
}
const sampleDoc = process.argv[2];
const wasmFile = process.argv[3];
(async () => {
  const manifest = { id: "interleaf", name: "Interleaf", version: "0.0.0", minAppVersion: "1.4.0", dir: ".obsidian/plugins/interleaf" };
  // Mode A: 3-file install without interleaf_wasm.wasm (tests embedded gzipped WASM + DecompressionStream)
  const p3 = new obsExports.default({
    vault: {
      configDir: ".obsidian",
      on: (name) => name,
      adapter: { readBinary: async () => { throw new Error("ENOENT"); } },
    },
    workspace: { on: (name) => name },
  }, manifest);
  await p3.onload();
  const e3 = await p3.ensureEngine();
  const parsed3 = e3.parse(sampleDoc);
  if (parsed3.artifacts.length !== 4 || parsed3.diagnostics.length !== 0) {
    throw new Error("3-file embedded WASM fallback parse mismatch");
  }
  // Mode B: 4-file install reading local interleaf_wasm.wasm
  const p4 = new obsExports.default({
    vault: {
      configDir: ".obsidian",
      on: (name) => name,
      adapter: { readBinary: async () => fs.readFileSync(wasmFile) },
    },
    workspace: { on: (name) => name },
  }, manifest);
  const e4 = await p4.ensureEngine();
  const parsed4 = e4.parse(sampleDoc);
  if (parsed4.artifacts.length !== 4 || parsed4.diagnostics.length !== 0) {
    throw new Error("4-file local WASM parse mismatch");
  }
  if (!registered.exts.some(([exts]) => exts.includes("leaf"))) {
    throw new Error("Plugin did not register .leaf extension");
  }
  if (!registered.blocks.includes("leaf") || !registered.blocks.includes("interleaf")) {
    throw new Error("Plugin did not register leaf/interleaf code block processors");
  }
  if (!registered.protocols.includes("interleaf-auth")) {
    throw new Error("Plugin did not register obsidian://interleaf-auth protocol handler");
  }
  if (
    registered.commands.length < 8 ||
    !registered.commands.includes("pull-remote-leaf") ||
    !registered.commands.includes("sync-remote-leaf")
  ) {
    throw new Error("Expected remote sync commands, got " + JSON.stringify(registered.commands));
  }
})().catch((err) => { console.error(err); process.exit(1); });
`;
run("node", [
  "-e",
  smokeScript,
  obsBundlePath,
  docSrc,
  path.join(ROOT, "editors/obsidian/dist/interleaf_wasm.wasm"),
]);
checks += 5;

// 8. Verify GitHub Linguist sample .leaf files parse cleanly against single-source WASM
const romansSample = engine.parse(fs.readFileSync(path.join(ROOT, "editors/linguist/samples/romans-8.leaf"), "utf8"));
assert(
  romansSample.diagnostics.length === 0,
  `editors/linguist/samples/romans-8.leaf expected 0 diagnostics, got ${JSON.stringify(romansSample.diagnostics)}`,
);
const ruleSample = engine.parse(fs.readFileSync(path.join(ROOT, "editors/linguist/samples/strongs-rule.leaf"), "utf8"));
assert(
  ruleSample.diagnostics.filter((d) => d.severity === "error").length === 0,
  `editors/linguist/samples/strongs-rule.leaf expected 0 errors, got ${JSON.stringify(ruleSample.diagnostics)}`,
);

console.log(
  `ALL EDITOR & LINGUIST CHECKS PASSED (${checks} assertions, v${rootVer}, VS Code + Obsidian read/write + 3-file WASM fallback + SHA-256 synced).`,
);
