import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  callWasm,
  engMaxVerse,
  findPhraseSpan,
  findPhraseSpans,
  getBooksCatalog,
  getEngVerseCounts,
  initInterleafWasm,
} from "../src/core/wasm-bridge";
import { accountProviderLabel, isRouteBibleHosted, resolveAccountOrigin } from "../src/core/account-sync";

let checks = 0;
function assert(cond: unknown, msg: string): void {
  checks++;
  if (!cond) {
    console.error(`SINGLE-SOURCE CHECK FAIL: ${msg}`);
    process.exit(1);
  }
}

const ROOT = process.cwd();
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// 1. Single-source-of-truth versification: no duplicate TS versification table.
const duplicateTablePath = path.join(ROOT, "src/core/v11n-eng.ts");
assert(
  !fs.existsSync(duplicateTablePath),
  "Duplicate TS versification table src/core/v11n-eng.ts must not exist; Rust interleaf-core via WASM is the single source of truth",
);

// 2. Embedded CLI WASM and standalone npm package WASM must match freshly built browser/JS WASM byte-for-byte.
const srcWasmPath = path.join(ROOT, "src/core/interleaf_wasm.wasm");
const pkgWasmPath = path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm");
const cliWasmGzPath = path.join(ROOT, "cli/leaf/interleaf_wasm.wasm.gz");
assert(fs.existsSync(srcWasmPath), "Missing src/core/interleaf_wasm.wasm (run bun run build:wasm)");
assert(fs.existsSync(pkgWasmPath), "Missing packages/interleaf/interleaf_wasm.wasm (run bun run build:wasm)");
assert(fs.existsSync(cliWasmGzPath), "Missing cli/leaf/interleaf_wasm.wasm.gz (run bun run build:wasm)");

const srcWasmBytes = fs.readFileSync(srcWasmPath);
const srcWasmHash = crypto.createHash("sha256").update(srcWasmBytes).digest("hex");
const pkgWasmHash = crypto.createHash("sha256").update(fs.readFileSync(pkgWasmPath)).digest("hex");
const cliWasmGzBytes = fs.readFileSync(cliWasmGzPath);
const cliWasmHash = crypto
  .createHash("sha256")
  .update(zlib.gunzipSync(cliWasmGzBytes))
  .digest("hex");
assert(
  srcWasmHash === pkgWasmHash,
  `packages/interleaf/interleaf_wasm.wasm hash (${pkgWasmHash.slice(0, 12)}) does not match src/core/interleaf_wasm.wasm (${srcWasmHash.slice(0, 12)})`,
);
assert(
  srcWasmHash === cliWasmHash,
  `Embedded CLI WASM hash (${cliWasmHash.slice(0, 12)}) does not match src/core/interleaf_wasm.wasm (${srcWasmHash.slice(0, 12)})`,
);

// 2b. WASM binary contract & ADR 0003 gzip size-budget guard (zero external tools).
const wasmModule = new WebAssembly.Module(srcWasmBytes);
const wasmImports = WebAssembly.Module.imports(wasmModule);
assert(
  wasmImports.length === 0,
  `interleaf_wasm.wasm must have zero host imports (found ${wasmImports.map((i) => `${i.module}.${i.name}`).join(", ")})`,
);
const wasmExportKinds = new Map(
  WebAssembly.Module.exports(wasmModule).map((e) => [e.name, e.kind]),
);
for (const [name, kind] of [
  ["memory", "memory"],
  ["alloc", "function"],
  ["dealloc", "function"],
  ["last_result_len", "function"],
] as const) {
  assert(
    wasmExportKinds.get(name) === kind,
    `interleaf_wasm.wasm missing required ABI export '${name}' (${kind})`,
  );
}
const MAX_WASM_GZ_BYTES = 1_200_000; // ADR 0003 revisit trigger (1.2 MB gz)
assert(
  cliWasmGzBytes.length <= MAX_WASM_GZ_BYTES,
  `cli/leaf/interleaf_wasm.wasm.gz (${cliWasmGzBytes.length} B) exceeds ADR 0003 ceiling (${MAX_WASM_GZ_BYTES} B)`,
);
assert(
  !srcWasmBytes.includes(Buffer.from("/Users/")),
  "src/core/interleaf_wasm.wasm must not leak local macOS /Users/ host paths (compile with --remap-path-prefix)",
);
const hostHome = process.env.HOME ?? "";
if (hostHome.length > 4) {
  assert(
    !srcWasmBytes.includes(Buffer.from(hostHome)),
    "src/core/interleaf_wasm.wasm must not leak $HOME path (compile with --remap-path-prefix)",
  );
}

// 3. No duplicated 85-book canon tables or reference regex parsers in TS or Swift.
const tsBible = readRepoFile("src/core/bible.ts");
for (const forbidden of ["RAW_BOOKS", "Wisdom of Solomon", "Song of the Three Young Men", "parseRefUncached"]) {
  assert(
    !tsBible.includes(forbidden),
    `src/core/bible.ts must not duplicate Rust canon/ref engine (found '${forbidden}')`,
  );
}
const swiftBible = readRepoFile("ios/Interleaf/Core/BibleCanon.swift");
for (const forbidden of ["Wisdom of Solomon", "Song of the Three Young Men", "chapRangeRegex", "crossRegex"]) {
  assert(
    !swiftBible.includes(forbidden),
    `ios/Interleaf/Core/BibleCanon.swift must not duplicate Rust canon/ref engine (found '${forbidden}')`,
  );
}

// 4. No duplicated query AST parser / evaluator in TS or Swift.
const tsQuery = readRepoFile("src/core/query.ts");
for (const forbidden of [
  "function parseWhereAst",
  "function evalWhereAst",
  "function parseTopLevelQuery",
  "function buildV55SearchEngine",
  "function extractBookHint",
]) {
  assert(
    !tsQuery.includes(forbidden),
    `src/core/query.ts must not duplicate Rust query/search engine (found '${forbidden}')`,
  );
}
const tsGuide = readRepoFile("src/core/guide.ts");
for (const forbidden of [
  "QUERY_FIELD_SYNONYMS",
  "QUERY_KNOWN_FIELDS",
  "QUERY_HAS_SYNONYMS",
  "function starterChipsForTarget",
  "function fieldValueChips",
]) {
  assert(
    !tsGuide.includes(forbidden),
    `src/core/guide.ts must delegate QL coaching/normalization to Rust wasm_guide_query (found '${forbidden}')`,
  );
}
const swiftOmnibox = readRepoFile("ios/Interleaf/Views/OmniboxView.swift");
for (const forbidden of [
  "func parseStructuredQuery",
  "verses where in ",
]) {
  assert(
    !swiftOmnibox.includes(forbidden),
    `ios/Interleaf/Views/OmniboxView.swift must delegate query parts parsing to Rust interleaf_parse_query_parts and emit valid 'ref in' book filters (found '${forbidden}')`,
  );
}
const swiftQuery = readRepoFile("ios/Interleaf/Core/StudyQueryEngine.swift");
for (const forbidden of [
  "enum VerseClause",
  "func splitLogical",
  "func parseClause",
  "func matchClause",
  "BibleSearchV55",
  "func extractBookHint",
]) {
  assert(
    !swiftQuery.includes(forbidden),
    `ios/Interleaf/Core/StudyQueryEngine.swift must not duplicate Rust query/search engine (found '${forbidden}')`,
  );
}

// 5. No duplicated .leaf 2-way line mutators or scoped script segment partitioners in TS or Swift.
const tsParser = readRepoFile("src/core/parser.ts");
for (const forbidden of ["function partitionTopLevelSegments", "function splitTrailingBracketRaw"]) {
  assert(
    !tsParser.includes(forbidden),
    `src/core/parser.ts must not duplicate Rust mutations engine (found '${forbidden}')`,
  );
}
const tsAppDef = readRepoFile("src/app/def.ts");
for (const forbidden of ["export function sanitizeAuthorSlug", "export function updateHumanHeaderActor"]) {
  assert(
    !tsAppDef.includes(forbidden),
    `src/app/def.ts must delegate actor normalization/header updates to Rust WASM via src/core/parser.ts (found '${forbidden}')`,
  );
}
const swiftMutations = readRepoFile("ios/Interleaf/Core/LeafMutations.swift");
for (const forbidden of ["func partitionSegments", "func splitTrailingBracket"]) {
  assert(
    !swiftMutations.includes(forbidden),
    `ios/Interleaf/Core/LeafMutations.swift must not duplicate Rust mutations engine (found '${forbidden}')`,
  );
}
const tsWorkspace = readRepoFile("src/core/workspace.ts");
assert(
  !tsWorkspace.includes("function canonicalizeForSemanticDiff") &&
    tsWorkspace.includes(`callWasm("wasm_normalize_tag"`),
  "src/core/workspace.ts must delegate semantic diffing & tag normalization to Rust WASM",
);
const tsComplete = readRepoFile("src/core/complete.ts");
for (const forbidden of [
  "HAS_COMPLETION_VALUES",
  "function suggestRefs",
  "function suggestTags",
  "function suggestEntities",
  "function suggestPlans",
]) {
  assert(
    !tsComplete.includes(forbidden),
    `src/core/complete.ts must delegate .leaf IntelliSense to Rust WASM (found '${forbidden}')`,
  );
}
const scriptDrawerTs = readRepoFile("src/app/script-drawer.ts");
assert(
  scriptDrawerTs.includes("renderIntelliSensePopover") && !scriptDrawerTs.includes("ac-bottom"),
  "src/app/script-drawer.ts must render caret-anchored IntelliSense popover (never legacy ac-bottom)",
);
const stylesCss = readRepoFile("src/styles.css") + "\n" + readRepoFile("src/styles-panels.css");
assert(
  stylesCss.includes(".intellisense-pop") && !stylesCss.includes(".script-legend-bar"),
  "src/styles*.css must define .intellisense-pop and never re-introduce legacy .script-legend-bar",
);
const pkgJson = readRepoFile("package.json");
const miseToml = readRepoFile("mise.toml");
assert(
  pkgJson.includes("check-deploy-safe.mjs") && miseToml.includes("check-deploy-safe.mjs"),
  "Both package.json deploy and mise.toml deploy must enforce scripts/check-deploy-safe.mjs",
);
const workerColdBackup = readRepoFile("worker/cold-backup.ts");
assert(
  workerColdBackup.includes("describeLeafCommitWasm") &&
    workerColdBackup.includes("hasSemanticLeafChangesWasm") &&
    !workerColdBackup.includes("lastBackedUpSource"),
  "worker/cold-backup.ts must delegate semantic commit diffing directly to Rust WASM without write-only lastBackedUpSource bloat",
);
for (const forbidden of [
  "BOOK_SHORT",
  "function buildFocusedSubject",
  "function pairUpdates",
  "function markSig",
]) {
  assert(
    !workerColdBackup.includes(forbidden),
    `worker/cold-backup.ts must delegate semantic commit diffing to Rust WASM (found '${forbidden}')`,
  );
}
const landingTs = readRepoFile("src/landing/landing-page.ts");
assert(
  !landingTs.includes("function mergeLeafSource") && landingTs.includes("mergeLeafForSync"),
  "src/landing/landing-page.ts must delegate .leaf import merging to Rust WASM mergeLeafForSync (no duplicate mergeLeafSource)",
);

// 5a. No duplicated canon tables, ref regex parsers, tag normalizers, or merge logic in Go CLI or Worker.
const cliDocGo = readRepoFile("cli/leaf/doc.go");
for (const forbidden of ["var BookNames", "func artifactKey("]) {
  assert(
    !cliDocGo.includes(forbidden),
    `cli/leaf/doc.go must delegate canon/merge/tag logic to Rust WASM (found '${forbidden}')`,
  );
}
assert(
  cliDocGo.includes(`callWasm("wasm_normalize_tag"`) &&
    cliDocGo.includes(`callWasm("wasm_merge_leaf_for_sync"`),
  "cli/leaf/doc.go must delegate NormalizeTag and UnionMerge to Rust WASM",
);
const cliBibleGo = readRepoFile("cli/internal/bible/bible.go");
for (const forbidden of [
  "var Books = []BookMeta",
  "reNaturalPassage",
  "reSpanPassage",
  "func resolveBookAlias",
]) {
  assert(
    !cliBibleGo.includes(forbidden),
    `cli/internal/bible/bible.go must delegate canon catalog & passage ref parsing to Rust WASM (found '${forbidden}')`,
  );
}
const workerCodecTs = readRepoFile("worker/user-leaf-codec.ts");
for (const forbidden of ["function expandSameChapterVerseRange", "function normalizeTag("]) {
  assert(
    !workerCodecTs.includes(forbidden),
    `worker/user-leaf-codec.ts must delegate BCV expansion & tag normalization to Rust WASM (found '${forbidden}')`,
  );
}

// 5a2. No duplicated phrase-mark matching in Web, Embed, iOS, or Go TUI (must delegate to Rust interleaf-core).
for (const [rel, forbiddenList] of [
  ["src/app/reader-inline.ts", ["indexOf(m.quote.toLowerCase())", "indexOf(qLower"]],
  ["src/app/omnibox.ts", ["indexOf(q.quote.toLowerCase())"]],
  ["src/app/triage-modal.ts", ["indexOf(quote.toLowerCase())"]],
  ["src/share/share-view.ts", ["m.quote ?? \"\").trim().toLowerCase()"]],
  ["src/engrave/model.ts", ["m.quote ?? \"\").trim().toLowerCase()"]],
  ["src/extensions/graph-view.ts", ["indexOf(m.quote.toLowerCase())"]],
  ["src/landing/landing-page.ts", ["indexOf(art.quote.toLowerCase())"]],
  ["packages/interleaf-embed/core.js", ["function normalizePhrase", "function normalizeChar", "normText.indexOf("]],
  ["ios/Interleaf/Views/FlowingParagraphView.swift", ["nsText.range(of: quote"]],
  ["ios/Interleaf/Views/ProposalTriageSheetView.swift", ["bodyAttr.range(of: q"]],
  ["ios/Interleaf/Core/NoteEngraver.swift", ["text.range(of: quote"]],
  ["cli/internal/tui/render_scripture.go", ["func normalizeMatchRunes"]],
] as const) {
  const txt = readRepoFile(rel);
  for (const forbidden of forbiddenList) {
    assert(
      !txt.includes(forbidden),
      `${rel} must delegate phrase-mark matching to Rust interleaf-core (found '${forbidden}')`,
    );
  }
}

// 5b. SwiftUI Release guard: SWIFT_REFLECTION_METADATA_LEVEL = none breaks @State/@Environment/@Namespace in Release builds.
for (const rel of ["scripts/generate-ios-xcodeproj.py", "ios/Interleaf.xcodeproj/project.pbxproj"]) {
  const txt = readRepoFile(rel);
  assert(
    !/SWIFT_REFLECTION_METADATA_LEVEL\s*=\s*none\b/.test(txt),
    `${rel} must not set SWIFT_REFLECTION_METADATA_LEVEL = none (SwiftUI DynamicProperty requires field reflection metadata in Release)`,
  );
}

// 5c. ADR 0008 anti-drift guards: unique ADR numbering, thin Rust ABI shells, zero Google Fonts CDNs, zero orphan wrangler, zero dead Effect Model/Msg entries.
const seenAdrNums = new Map<string, string>();
for (const entry of fs.readdirSync(path.join(ROOT, "adr"))) {
  const m = /^(\d{4})-.+\.md$/.exec(entry);
  if (!m) continue;
  const num = m[1]!;
  assert(
    !seenAdrNums.has(num),
    `Duplicate ADR number ${num}: '${seenAdrNums.get(num)}' and '${entry}' (renumber before merging per ADR 0008)`,
  );
  seenAdrNums.set(num, entry);
}
for (const abiRel of ["crates/interleaf-wasm/src/lib.rs", "crates/interleaf-ffi/src/lib.rs"]) {
  const abiSrc = readRepoFile(abiRel);
  for (const forbidden of ["parse_json(", "push_json_escaped(", "push_json_str_array(", "JsonVal"]) {
    assert(
      !abiSrc.includes(forbidden),
      `${abiRel} must remain a thin ABI wrapper over interleaf-core/interleaf-import bridge modules (found '${forbidden}')`,
    );
  }
}

assert(
  !pkgJson.includes('"wrangler"'),
  'package.json must not re-add orphan "wrangler" dependency (Cloudflare Workers Builds / cf CLI is canonical)',
);

const walkTsFiles = (dir: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkTsFiles(full, out);
    else if (entry.name.endsWith(".ts") || entry.name.endsWith(".mjs")) out.push(full);
  }
  return out;
};

for (const relFile of [
  ...walkTsFiles(path.join(ROOT, "src")).map((p) => path.relative(ROOT, p)),
  ...walkTsFiles(path.join(ROOT, "worker")).map((p) => path.relative(ROOT, p)),
  "scripts/build-docs.mjs",
  "scripts/sync-pwa.mjs",
]) {
  const content = readRepoFile(relFile);
  assert(
    !content.includes("fonts.googleapis.com") && !content.includes("fonts.gstatic.com"),
    `${relFile} must not reference third-party Google Fonts CDNs (self-hosted fonts only per DESIGN.md & ADR 0008)`,
  );
}

const srcTsTexts = walkTsFiles(path.join(ROOT, "src")).map((p) => fs.readFileSync(p, "utf8"));
const defSrc = readRepoFile("src/app/def.ts");
const modelBody = defSrc.match(/export const Model = Schema\.Struct\(\{([\s\S]*?)\n\}\);/)?.[1] ?? "";
for (const m of modelBody.matchAll(/^\s{2}([a-zA-Z0-9_]+):/gm)) {
  const field = m[1]!;
  const rx = new RegExp(`\\b${field}\\b`, "g");
  const count = srcTsTexts.reduce((acc, txt) => acc + (txt.match(rx)?.length ?? 0), 0);
  assert(
    count >= 3,
    `src/app/def.ts Model field '${field}' is unreferenced outside declaration/init (${count} occurrences in src/); remove dead state per ADR 0008`,
  );
}
const msgStart = defSrc.indexOf("export const Msg =");
const msgBody = msgStart >= 0 ? defSrc.slice(msgStart, defSrc.indexOf("\n});", msgStart)) : "";
for (const m of msgBody.matchAll(/^\s{2}([A-Z][a-zA-Z0-9_]+):/gm)) {
  const variant = m[1]!;
  const rx = new RegExp(`\\b${variant}\\b`, "g");
  const count = srcTsTexts.reduce((acc, txt) => acc + (txt.match(rx)?.length ?? 0), 0);
  assert(
    count >= 3,
    `src/app/def.ts Msg variant '${variant}' is unreferenced outside declaration/handler (${count} occurrences in src/); remove dead Msg per ADR 0008`,
  );
}

// 5c2. Dead CSS selector reachability across all 5 web stylesheets (ADR 0008 revisit trigger).
{
  const walkCodeFiles = (dir: string, out: string[] = []): string[] => {
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target" || entry.name === "data" || entry.name.startsWith(".")) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walkCodeFiles(full, out);
      else if (/\.(?:ts|tsx|js|mjs|html)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  const cssRefBlob = [
    readRepoFile("index.html"),
    readRepoFile("landing/index.html"),
    readRepoFile("vite.config.ts"),
    ...["src", "worker", "editors", "packages", "scripts"].flatMap((d) =>
      walkCodeFiles(path.join(ROOT, d))
        .filter((p) => !p.endsWith(path.join("scripts", "verify-v11n.ts")))
        .map((p) => fs.readFileSync(p, "utf8")),
    ),
  ].join("\n");

  const dynPrefixes = new Set<string>();
  for (const m of cssRefBlob.matchAll(/['"` ]([a-z][a-z0-9]*(?:-[a-z0-9]+)*-)(?:\$\{|['"`])/g)) {
    dynPrefixes.add(m[1]!);
  }
  const refClassTokens = new Set<string>();
  for (const m of cssRefBlob.matchAll(/[a-zA-Z_][a-zA-Z0-9_-]*/g)) {
    refClassTokens.add(m[0]!);
  }
  const CSS_LIB_ALLOWLIST = new Set([
    "pele-cluster", // Emitted at runtime by the `pele` SVG graph layout library
  ]);

  const extractCssClasses = (css: string): string[] => {
    const cleaned = css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
    const classes = new Set<string>();
    let header = "";
    for (let i = 0; i < cleaned.length; i++) {
      const ch = cleaned[i]!;
      if (ch === "{") {
        const trimmed = header.trim();
        if (trimmed && !trimmed.startsWith("@")) {
          // Strip attribute selectors like `[href="foo.bar"]` before scanning `.class` tokens
          const cleanSel = trimmed.replace(/\[[^\]]*\]/g, "");
          for (const m of cleanSel.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
            classes.add(m[1]!);
          }
        }
        header = "";
      } else if (ch === "}" || ch === ";") {
        header = "";
      } else {
        header += ch;
      }
    }
    return [...classes].sort();
  };

  const dynPrefixList = [...dynPrefixes];
  for (const cssRel of [
    "src/styles.css",
    "src/styles-panels.css",
    "src/landing/landing.css",
    "src/extensions/graph-view.css",
    "src/share/share-view.css",
    "src/engrave/engraver.css",
  ]) {
    const classes = extractCssClasses(readRepoFile(cssRel));
    const dead = classes.filter(
      (c) =>
        !CSS_LIB_ALLOWLIST.has(c) &&
        !refClassTokens.has(c) &&
        !dynPrefixList.some((pref) => c.startsWith(pref)),
    );
    assert(
      dead.length === 0,
      `${cssRel} contains ${dead.length} unreferenced CSS class(es) per ADR 0008: ${dead.slice(0, 12).map((c) => `.${c}`).join(", ")}`,
    );
  }

  // 5c3. Strictly-dead TS value exports in src/ and worker/ (0 external refs AND 1 total occurrence).
  const allCodePaths = [
    path.join(ROOT, "vite.config.ts"),
    path.join(ROOT, "cloudflare.config.ts"),
    ...["src", "worker", "capture", "scripts", "packages", "editors"].flatMap((d) =>
      walkCodeFiles(path.join(ROOT, d)),
    ),
  ].filter((p) => fs.existsSync(p));
  const codeTextByRel = new Map<string, string>(
    allCodePaths.map((p) => [path.relative(ROOT, p), fs.readFileSync(p, "utf8")]),
  );
  const identCounts = new Map<string, number>();
  for (const text of codeTextByRel.values()) {
    for (const m of text.matchAll(/\b[A-Za-z_]\w*\b/g)) {
      const id = m[0]!;
      identCounts.set(id, (identCounts.get(id) ?? 0) + 1);
    }
  }
  const deadExports: string[] = [];
  for (const [rel, text] of codeTextByRel) {
    if ((!rel.startsWith("src/") && !rel.startsWith("worker/")) || !rel.endsWith(".ts")) continue;
    for (const m of text.matchAll(/^export (?:async )?(?:function|const|class|let) (\w+)/gm)) {
      const sym = m[1]!;
      if ((identCounts.get(sym) ?? 0) <= 1) {
        deadExports.push(`${rel}:${sym}`);
      }
    }
  }
  assert(
    deadExports.length === 0,
    `Strictly-dead TS value export(s) (never referenced internally or externally per ADR 0008): ${deadExports.join(", ")}`,
  );
}

// 5d. Cross-surface ActorKind, provenance metadata, and single-source `.leaf` highlighter parity guards.
{
  const expectedActorKinds = ["human", "source", "ai", "group", "rule", "tool"] as const;
  const expectedMetaKeys = ["by", "via", "verified", "date", "rel", "plan", "tr"] as const;

  const pkgDts = readRepoFile("packages/interleaf/index.d.ts");
  const pkgHighlightJs = readRepoFile("packages/interleaf/highlight.js");
  const tmGrammar = readRepoFile("editors/interleaf.tmLanguage.json");
  const openapiSrc = readRepoFile("scripts/openapi-spec.mjs");
  const webActorDisplay = readRepoFile("src/core/actor-display.ts");
  const iosCanon = readRepoFile("ios/Interleaf/Core/BibleCanon.swift");
  const webHighlight = readRepoFile("src/core/highlight.ts");
  const docsBuild = readRepoFile("scripts/build-docs.mjs");
  const docsHighlight = readRepoFile("scripts/docs-highlight.mjs");

  for (const kind of expectedActorKinds) {
    assert(pkgDts.includes(`"${kind}"`), `packages/interleaf/index.d.ts missing ActorKind '${kind}'`);
    assert(pkgHighlightJs.includes(kind), `packages/interleaf/highlight.js tokenizer missing ActorKind '${kind}'`);
    assert(tmGrammar.includes(kind), `editors/interleaf.tmLanguage.json missing ActorKind '${kind}'`);
    assert(openapiSrc.includes(`"${kind}"`), `scripts/openapi-spec.mjs Blame.actorKind enum missing '${kind}'`);
    assert(webActorDisplay.includes(`${kind}:`), `src/core/actor-display.ts missing '${kind}:' handling`);
    assert(iosCanon.includes(`${kind}:`), `ios/Interleaf/Core/BibleCanon.swift displayActor missing '${kind}:' handling`);
  }
  for (const key of expectedMetaKeys) {
    assert(tmGrammar.includes(key), `editors/interleaf.tmLanguage.json missing metadata key '${key}'`);
  }
  assert(openapiSrc.includes("via:"), "scripts/openapi-spec.mjs Blame schema missing 'via' property");
  assert(
    openapiSrc.includes("PatchOpsRequest") && openapiSrc.includes("StructuredLeafOp"),
    "scripts/openapi-spec.mjs must document structured JSON ops on PATCH /v1/leaf",
  );
  const workerCodec = readRepoFile("worker/user-leaf-codec.ts");
  assert(
    workerCodec.includes("applyStructuredOpsWasm(") && !workerCodec.includes("function formatOutlineLinesToNoteText("),
    "worker/user-leaf-codec.ts must delegate applyLeafMutations to Rust core applyStructuredOpsWasm instead of duplicating AST rewrites in TypeScript",
  );
  assert(
    !webHighlight.includes("function splitComment(") && webHighlight.includes("packages/interleaf/highlight.js"),
    "src/core/highlight.ts must delegate .leaf line tokenization to packages/interleaf/highlight.js",
  );
  assert(
    !docsBuild.includes("function highlightInterleafInline(") &&
      !docsHighlight.includes("function highlightInterleafInline(") &&
      docsHighlight.includes("packages/interleaf/highlight.js"),
    "scripts/docs-highlight.mjs must delegate .leaf highlighting to packages/interleaf/highlight.js",
  );

  // Isolated Capture Worker (`capture/`): zero vendored WASM copies, zero raw WASM pointer pokes, zero duplicate highlighter
  assert(
    !fs.existsSync(path.join(ROOT, "capture/vendor")),
    "capture/vendor/ must not exist; import directly from ../packages/interleaf",
  );
  assert(
    !fs.existsSync(path.join(ROOT, "capture/public/interleaf_wasm.wasm")),
    "capture/public/interleaf_wasm.wasm must not be copied/committed; Vite bundles ../packages/interleaf/interleaf_wasm.wasm directly",
  );
  const captureHighlight = readRepoFile("capture/src/ui/leaf-highlight.ts");
  assert(
    !captureHighlight.includes("function splitComment(") && captureHighlight.includes("packages/interleaf/highlight.js"),
    "capture/src/ui/leaf-highlight.ts must delegate .leaf tokenization to packages/interleaf/highlight.js",
  );
  const captureOfflineSearch = readRepoFile("capture/src/core/offline-search.ts");
  assert(
    !captureOfflineSearch.includes("interface SearchWasmExports") &&
      !captureOfflineSearch.includes("function callWasmBytes(") &&
      captureOfflineSearch.includes("loadSearchPack(") &&
      captureOfflineSearch.includes("searchScripture("),
    "capture/src/core/offline-search.ts must call packages/interleaf loadSearchPack/searchScripture instead of raw WASM pointer pokes",
  );

  // Single-source `.leaf` serializers: Share, Web Engraver, and iOS Engraver must delegate to Rust core `serialize_document`
  const shareSrc = readRepoFile("src/core/share.ts");
  assert(
    !shareSrc.includes("function formatMetaBracket(") &&
      !shareSrc.includes("function renderArtifactLine(") &&
      shareSrc.includes("serializeDocumentWasm("),
    "src/core/share.ts must delegate .leaf serialization to Rust core serializeDocumentWasm",
  );
  const engraveModelSrc = readRepoFile("src/engrave/model.ts");
  assert(
    !engraveModelSrc.includes("metaParts.push(`verified ") &&
      engraveModelSrc.includes("serializeDocumentWasm("),
    "src/engrave/model.ts must delegate .leaf serialization to Rust core serializeDocumentWasm",
  );
  const pngMetaTs = readRepoFile("src/engrave/png-meta.ts");
  assert(
    pngMetaTs.includes("embedLeafContainerWasm(") &&
      pngMetaTs.includes("extractLeafContainerWasm(") &&
      !pngMetaTs.includes("function buildItxtChunk(") &&
      !pngMetaTs.includes("crc32("),
    "src/engrave/png-meta.ts must delegate PNG/PDF .leaf containers to single-source Rust WASM",
  );
  const pngMetaSwift = readRepoFile("ios/Interleaf/Core/PngLeafMeta.swift");
  assert(
    pngMetaSwift.includes("InterleafFFI.embedLeafContainer(") &&
      pngMetaSwift.includes("InterleafFFI.extractLeafContainer(") &&
      !pngMetaSwift.includes("crcTable") &&
      !pngMetaSwift.includes("chunkITXt"),
    "ios/Interleaf/Core/PngLeafMeta.swift must delegate PNG/PDF .leaf containers to single-source Rust C-FFI",
  );
  const iosEngraverSrc = readRepoFile("ios/Interleaf/Core/NoteEngraver.swift");
  assert(
    !iosEngraverSrc.includes("metaParts.append(\"verified ") &&
      iosEngraverSrc.includes("InterleafFFI.serializeDocument("),
    "ios/Interleaf/Core/NoteEngraver.swift must delegate .leaf serialization to InterleafFFI.serializeDocument",
  );

  // Single-source proposal validation across Worker /v1/leaf, Worker MCP, and Go CLI MCP
  const workerLeafSrc = readRepoFile("worker/user-leaf.ts");
  assert(
    !workerLeafSrc.includes("function findDisallowedProposal(") &&
      workerLeafSrc.includes("validateProposalWasm("),
    "worker/user-leaf.ts must delegate proposal validation to Rust core validateProposalWasm",
  );
  const workerMcpSrc = readRepoFile("worker/mcp.ts");
  assert(
    !workerMcpSrc.includes("for (const a of parsedFrag.artifacts)") &&
      workerMcpSrc.includes("validateProposalWasm(") &&
      !workerMcpSrc.includes("status = proposed"),
    "worker/mcp.ts must delegate proposal validation to Rust core validateProposalWasm and never emit invalid `status = proposed` queries",
  );
  const goMcpSrc = readRepoFile("cli/internal/mcp/server.go");
  assert(
    !goMcpSrc.includes("for _, a := range parsedFrag.Artifacts") &&
      goMcpSrc.includes("leaf.ValidateProposal("),
    "cli/internal/mcp/server.go must delegate proposal validation to Rust core leaf.ValidateProposal",
  );

  // Single-source offline draft-fence conversion symmetry across WASM, FFI, npm, Web, iOS, and Go CLI
  const wasmLibRs = readRepoFile("crates/interleaf-wasm/src/lib.rs");
  const ffiLibRs = readRepoFile("crates/interleaf-ffi/src/lib.rs");
  const ffiHeader = readRepoFile("crates/interleaf-ffi/include/interleaf_ffi.h");
  const pkgIndexJs = readRepoFile("packages/interleaf/index.js");
  const webWasmBridge = readRepoFile("src/core/wasm-bridge.ts");
  const swiftFfi = readRepoFile("ios/Interleaf/Core/InterleafFFI.swift");
  const mutationsRs = readRepoFile("crates/interleaf-core/src/mutations.rs");
  const bridgeRs = readRepoFile("crates/interleaf-core/src/bridge.rs");
  const convertRs = readRepoFile("crates/interleaf-core/src/convert.rs");
  const releaseMjs = readRepoFile("scripts/release.mjs");
  const releaseYml = readRepoFile(".github/workflows/release.yml");
  const cliMainGo = readRepoFile("cli/cmd/interleaf/main.go");
  const pyInit = readRepoFile("packages/python/interleaf_core/__init__.py");
  const pyProject = readRepoFile("packages/python/pyproject.toml");
  const swiftPkgManifest = readRepoFile("Package.swift");
  const swiftPkgCore = readRepoFile("packages/swift/Sources/InterleafCore/InterleafCore.swift");
  const androidJniC = readRepoFile("packages/android/jni/interleaf_jni.c");
  const androidKt = readRepoFile("packages/android/src/main/kotlin/bible/interleaf/InterleafCore.kt");
  const androidPom = readRepoFile("packages/android/pom.xml");

  // 5e-1. Exhaustive Rust WASM <-> C-FFI <-> C header <-> Web bridge <-> npm SDK export symmetry.
  // Any new `wasm_<name>` export in crates/interleaf-wasm MUST be wired symmetrically everywhere
  // unless explicitly categorized as web-only or app-internal.
  const WASM_ONLY_EXPORTS = new Set([
    "detect_import_format",
    "map_color_to_style",
    "normalize_date",
    "normalize_external_ref",
    "export_obsidian",
  ]);
  const APP_INTERNAL_EXPORTS = new Set([
    "register_layer",
    "query_layer",
    "build_leaf_atlas",
  ]);
  const wasmExportNames = Array.from(
    wasmLibRs.matchAll(/pub extern "C" fn wasm_([a-z0-9_]+)/g),
    (m) => m[1]!,
  );
  const ffiExportNames = new Set(
    Array.from(ffiLibRs.matchAll(/pub extern "C" fn interleaf_([a-z0-9_]+)/g), (m) => m[1]!),
  );
  const hdrExportNames = new Set(
    Array.from(ffiHeader.matchAll(/\binterleaf_([a-z0-9_]+)\s*\(/g), (m) => m[1]!),
  );
  assert(wasmExportNames.length >= 49, `Expected >=49 wasm_* exports in interleaf-wasm (found ${wasmExportNames.length})`);
  for (const name of wasmExportNames) {
    assert(
      webWasmBridge.includes(`"wasm_${name}"`),
      `src/core/wasm-bridge.ts missing WASM export 'wasm_${name}'`,
    );
    if (!WASM_ONLY_EXPORTS.has(name)) {
      assert(
        ffiExportNames.has(name),
        `crates/interleaf-ffi/src/lib.rs missing C-FFI export 'interleaf_${name}' matching 'wasm_${name}'`,
      );
      assert(
        hdrExportNames.has(name),
        `crates/interleaf-ffi/include/interleaf_ffi.h missing declaration 'interleaf_${name}'`,
      );
    }
    if (!APP_INTERNAL_EXPORTS.has(name)) {
      assert(
        pkgIndexJs.includes(`"wasm_${name}"`),
        `packages/interleaf/index.js missing npm SDK binding for 'wasm_${name}'`,
      );
    }
  }
  let publicFfiCount = 0;
  for (const ffiName of ffiExportNames) {
    if (ffiName === "free_string") continue;
    assert(
      hdrExportNames.has(ffiName),
      `crates/interleaf-ffi/include/interleaf_ffi.h missing header declaration for 'interleaf_${ffiName}'`,
    );
    if (APP_INTERNAL_EXPORTS.has(ffiName)) continue;
    publicFfiCount++;
    const fullSym = `interleaf_${ffiName}`;
    assert(
      pyInit.includes(`"${fullSym}"`),
      `packages/python/interleaf_core/__init__.py missing public C-FFI binding for '${fullSym}'`,
    );
    assert(
      swiftPkgCore.includes(`${fullSym}(`),
      `packages/swift/Sources/InterleafCore/InterleafCore.swift missing public C-FFI call for '${fullSym}'`,
    );
    assert(
      androidJniC.includes(fullSym),
      `packages/android/jni/interleaf_jni.c missing public C-FFI binding for '${fullSym}'`,
    );
  }

  // 5e-1b. Exhaustive Android JNI C <-> Kotlin `external fun` parity + zero duplicated canon tables in native packages.
  const jniJavaNames = Array.from(
    androidJniC.matchAll(/^LEAF_JNI_FN[01]\(([A-Za-z0-9_]+),/gm),
    (m) => m[1]!,
  );
  assert(
    jniJavaNames.length >= publicFfiCount,
    `packages/android/jni/interleaf_jni.c JNI count (${jniJavaNames.length}) must cover all public interleaf-ffi exports (${publicFfiCount})`,
  );
  for (const javaName of jniJavaNames) {
    assert(
      androidKt.includes(`@JvmStatic external fun ${javaName}(`),
      `packages/android/src/main/kotlin/bible/interleaf/InterleafCore.kt missing '@JvmStatic external fun ${javaName}('`,
    );
  }
  for (const [rel, txt] of [
    ["packages/python/interleaf_core/__init__.py", pyInit],
    ["packages/swift/Sources/InterleafCore/InterleafCore.swift", swiftPkgCore],
    ["packages/android/src/main/kotlin/bible/interleaf/InterleafCore.kt", androidKt],
  ] as const) {
    for (const forbidden of ["Wisdom of Solomon", "Song of the Three Young Men"]) {
      assert(
        !txt.includes(forbidden),
        `${rel} must not duplicate Rust 85-book canon tables (found '${forbidden}')`,
      );
    }
  }

  // 5e-2. Exhaustive Rust `apply_mutation_json_with_corpus` ops <-> npm `MutationPayload` union parity.
  const mutFnStart = mutationsRs.indexOf("pub fn apply_mutation_json_with_corpus");
  assert(mutFnStart >= 0, "Could not locate apply_mutation_json_with_corpus in mutations.rs");
  const mutOps = Array.from(
    mutationsRs.slice(mutFnStart).matchAll(/^\s+"([a-zA-Z0-9_]+)"\s*=>/gm),
    (m) => m[1]!,
  );
  assert(mutOps.length >= 27, `Expected >=27 mutation ops in mutations.rs (found ${mutOps.length})`);
  for (const op of mutOps) {
    assert(
      pkgDts.includes(`op: "${op}"`),
      `packages/interleaf/index.d.ts MutationPayload missing Rust mutation op '${op}'`,
    );
  }

  // 5e-3. Exhaustive `convert_draft_blocks_json` request & response field parity across ALL 4 hosts (npm, Web, iOS, Go).
  const convFnStart = bridgeRs.indexOf("pub fn convert_draft_blocks_json");
  const convFnEnd = bridgeRs.indexOf("\n    }", convFnStart);
  assert(convFnStart >= 0 && convFnEnd > convFnStart, "Could not locate convert_draft_blocks_json in bridge.rs");
  const convInputKeys = Array.from(
    bridgeRs.slice(convFnStart, convFnEnd).matchAll(/val\s*\.get\("([a-zA-Z0-9_]+)"\)/g),
    (m) => m[1]!,
  );
  assert(
    convInputKeys.length >= 6,
    `Expected >=6 convert_draft_blocks_json input fields in bridge.rs (found ${convInputKeys.join(", ")})`,
  );
  const convOutStart = convertRs.indexOf("impl ConvertDraftResult");
  const convOutEnd = convertRs.indexOf("\n}", convOutStart);
  assert(convOutStart >= 0 && convOutEnd > convOutStart, "Could not locate ConvertDraftResult::to_json in convert.rs");
  const convOutputKeys = Array.from(
    convertRs.slice(convOutStart, convOutEnd).matchAll(/\\"([a-zA-Z0-9_]+)\\":/g),
    (m) => m[1]!,
  );
  assert(
    convOutputKeys.length >= 7,
    `Expected >=7 ConvertDraftResult output fields in convert.rs (found ${convOutputKeys.join(", ")})`,
  );
  for (const key of convInputKeys) {
    assert(pkgIndexJs.includes(key), `packages/interleaf/index.js convertDraftBlocks missing input field '${key}'`);
    if (key !== "source") {
      assert(pkgDts.includes(key), `packages/interleaf/index.d.ts ConvertDraftOptions missing input field '${key}'`);
    }
    assert(webWasmBridge.includes(key), `src/core/wasm-bridge.ts convertDraftBlocksWasm missing input field '${key}'`);
    assert(swiftFfi.includes(`"${key}"`), `ios/Interleaf/Core/InterleafFFI.swift convertDraftBlocks missing input field '${key}'`);
    assert(cliDocGo.includes(`json:"${key}`), `cli/leaf/doc.go ConvertDraftBlocksWithOptions missing input field '${key}'`);
    assert(pyInit.includes(`"${key}"`), `packages/python/interleaf_core/__init__.py convert_draft_blocks missing input field '${key}'`);
    assert(swiftPkgCore.includes(`"${key}"`), `packages/swift/Sources/InterleafCore/InterleafCore.swift convertDraftBlocks missing input field '${key}'`);
    assert(androidKt.includes(`"${key}"`), `packages/android/src/main/kotlin/bible/interleaf/InterleafCore.kt convertDraftBlocks missing input field '${key}'`);
  }
  for (const key of convOutputKeys) {
    assert(pkgDts.includes(key), `packages/interleaf/index.d.ts ConvertDraftResult missing output field '${key}'`);
    assert(webWasmBridge.includes(key), `src/core/wasm-bridge.ts ConvertDraftResult missing output field '${key}'`);
    assert(swiftFfi.includes(`let ${key}:`), `ios/Interleaf/Core/InterleafFFI.swift CoreConvertDraftResult missing output field '${key}'`);
    assert(cliDocGo.includes(`json:"${key}"`), `cli/leaf/doc.go ConvertDraftResult missing output field '${key}'`);
    assert(pyInit.includes(`${key}:`), `packages/python/interleaf_core/__init__.py ConvertDraftResult missing output field '${key}'`);
    assert(swiftPkgCore.includes(`public let ${key}:`), `packages/swift/Sources/InterleafCore/InterleafCore.swift ConvertDraftResult missing output field '${key}'`);
    assert(androidKt.includes(`val ${key}:`), `packages/android/src/main/kotlin/bible/interleaf/InterleafCore.kt ConvertDraftResult missing output field '${key}'`);
  }

  // 5e-4. Scoped format symmetry across all 7 host clients (npm, Web, iOS, Go, Python, SwiftPM, Android).
  for (const [rel, txt] of [
    ["packages/interleaf/index.js", pkgIndexJs],
    ["packages/interleaf/index.d.ts", pkgDts],
    ["src/core/parser.ts", tsParser],
    ["ios/Interleaf/Core/LeafMutations.swift", swiftMutations],
    ["cli/leaf/doc.go", cliDocGo],
    ["packages/python/interleaf_core/__init__.py", pyInit],
    ["packages/swift/Sources/InterleafCore/InterleafCore.swift", swiftPkgCore],
    ["packages/android/src/main/kotlin/bible/interleaf/InterleafCore.kt", androidKt],
  ] as const) {
    assert(
      txt.includes(`"formatScopedScript"`),
      `${rel} must expose single-source Rust 'formatScopedScript' for scoped view formatting`,
    );
  }

  // 5e-5. SearchPackV3 SHA-256 parity between Web/iOS Brotli pack and Go CLI embedded gzip pack.
  const srcSearchPackBrPath = path.join(ROOT, "src/data/search-pack.json.br");
  const cliSearchPackGzPath = path.join(ROOT, "cli/internal/bible/search-pack.json.gz");
  assert(fs.existsSync(srcSearchPackBrPath), "Missing src/data/search-pack.json.br");
  assert(
    fs.existsSync(cliSearchPackGzPath),
    "Missing cli/internal/bible/search-pack.json.gz (run mise run sync:packages)",
  );
  const srcPackHash = crypto
    .createHash("sha256")
    .update(zlib.brotliDecompressSync(fs.readFileSync(srcSearchPackBrPath)))
    .digest("hex");
  const cliPackHash = crypto
    .createHash("sha256")
    .update(zlib.gunzipSync(fs.readFileSync(cliSearchPackGzPath)))
    .digest("hex");
  assert(
    srcPackHash === cliPackHash,
    `cli/internal/bible/search-pack.json.gz hash (${cliPackHash.slice(0, 12)}) does not match src/data/search-pack.json.br (${srcPackHash.slice(0, 12)}); run mise run sync:packages`,
  );
  assert(
    cliBibleGo.includes("//go:embed search-pack.json.gz") &&
      cliBibleGo.includes("SetDefaultSearchPackLoader") &&
      cliDocGo.includes(`"wasm_load_search_pack"`) &&
      cliDocGo.includes(`"wasm_search_scripture"`),
    "Go CLI must lazily embed SearchPackV3 via SetDefaultSearchPackLoader and wire wasm_load_search_pack/wasm_search_scripture",
  );

  // 5e-6. Lockstep version & release manifest parity across JS, Rust, Go, Python, SwiftPM, Android & iOS.
  const rootPkgVer = (JSON.parse(pkgJson) as { version: string }).version;
  const cliVerMatch = /^var\s+version\s*=\s*"([^"]+)"/m.exec(cliMainGo);
  assert(
    cliVerMatch?.[1] === rootPkgVer,
    `cli/cmd/interleaf/main.go var version (${cliVerMatch?.[1] ?? "missing"}) must match package.json (${rootPkgVer})`,
  );
  const pyVerMatch = /^version\s*=\s*"([^"]+)"/m.exec(pyProject);
  assert(
    pyVerMatch?.[1] === rootPkgVer,
    `packages/python/pyproject.toml version (${pyVerMatch?.[1] ?? "missing"}) must match package.json (${rootPkgVer})`,
  );
  const swiftVerMatch = /^let\s+releaseVersion\s*=\s*"([^"]+)"/m.exec(swiftPkgManifest);
  assert(
    swiftVerMatch?.[1] === rootPkgVer,
    `Package.swift releaseVersion (${swiftVerMatch?.[1] ?? "missing"}) must match package.json (${rootPkgVer})`,
  );
  assert(
    /^let\s+releaseChecksum\s*=\s*"[0-9a-f]{64}"/m.test(swiftPkgManifest),
    "Package.swift releaseChecksum must be a 64-char lowercase hex SHA-256 string",
  );
  const androidVerMatch = /<artifactId>interleaf-android<\/artifactId>\s*<version>([^<]+)<\/version>/.exec(androidPom);
  assert(
    androidVerMatch?.[1] === rootPkgVer,
    `packages/android/pom.xml version (${androidVerMatch?.[1] ?? "missing"}) must match package.json (${rootPkgVer})`,
  );
  const rootLicenseBytes = fs.readFileSync(path.join(ROOT, "LICENSE"));
  for (const licRel of ["packages/python/LICENSE", "packages/android/LICENSE"]) {
    assert(
      fs.readFileSync(path.join(ROOT, licRel)).equals(rootLicenseBytes),
      `${licRel} must match root LICENSE (run mise run sync:packages)`,
    );
  }
  for (const requiredReleasePath of [
    "package.json",
    "Package.swift",
    "packages/interleaf/package.json",
    "packages/interleaf-embed/package.json",
    "packages/python/pyproject.toml",
    "packages/python/LICENSE",
    "packages/android/pom.xml",
    "packages/android/LICENSE",
    "crates/Cargo.toml",
    "crates/Cargo.lock",
    "crates/interleaf-import/Cargo.toml",
    "ios/Interleaf.xcodeproj/project.pbxproj",
    "cli/cmd/interleaf/main.go",
    "cli/leaf/interleaf_wasm.wasm.gz",
    "cli/internal/bible/search-pack.json.gz",
    "README.md",
    "packages/swift/README.md",
    "packages/android/README.md",
  ]) {
    assert(
      releaseMjs.includes(`"${requiredReleasePath}"`),
      `scripts/release.mjs ALLOWED_RELEASE_PATHS missing '${requiredReleasePath}'`,
    );
  }
  for (const requiredYmlCheck of [
    "cli/cmd/interleaf/main.go",
    "packages/python/pyproject.toml",
    "packages/android/pom.xml",
    "Package.swift",
  ]) {
    assert(
      releaseYml.includes(requiredYmlCheck),
      `.github/workflows/release.yml must verify ${requiredYmlCheck} version against release tag`,
    );
  }

  // 5e-7. Exhaustive diagnostic code parity across Rust parser.rs <-> SPEC.md <-> docs/reference/diagnostics.md <-> vectors/v0.1.json.
  const parserRs = readRepoFile("crates/interleaf-core/src/parser.rs");
  const specMd = readRepoFile("SPEC.md");
  const diagDocMd = readRepoFile("docs/reference/diagnostics.md");
  const vectorsJson = JSON.parse(readRepoFile("vectors/v0.1.json")) as {
    documents: Array<{ expectErrors?: string[]; expectWarnings?: string[] }>;
  };
  const parserCodes = new Set(
    Array.from(parserRs.matchAll(/"([EW][0-9]{3})"/g), (m) => m[1]!),
  );
  const vectorCodes = new Set<string>();
  for (const docVec of vectorsJson.documents) {
    for (const c of docVec.expectErrors ?? []) vectorCodes.add(c);
    for (const c of docVec.expectWarnings ?? []) vectorCodes.add(c);
  }
  assert(parserCodes.size >= 25, `Expected >=25 diagnostic codes in parser.rs (found ${parserCodes.size})`);
  for (const code of parserCodes) {
    assert(
      specMd.includes(`| \`${code}\` |`),
      `SPEC.md diagnostic table missing individual row for '${code}' emitted by parser.rs`,
    );
    assert(
      diagDocMd.includes(`| \`${code}\` |`),
      `docs/reference/diagnostics.md missing individual row for '${code}' emitted by parser.rs`,
    );
    assert(
      vectorCodes.has(code),
      `vectors/v0.1.json missing conformance vector asserting diagnostic '${code}'`,
    );
  }

  // 5f. Deterministic public-repo hygiene, legal compliance, contributor safety & supply-chain guards.
  // 5f-1. Contributor hooks must stay strictly opt-in (no silent git core.hooksPath hijack on install/cd,
  //       and macOS background iOS OTA must require explicit opt-in + dpshde/interleaf origin).
  const rootPkgJson = JSON.parse(readRepoFile("package.json")) as { scripts?: Record<string, string> };
  const prepareScript = rootPkgJson.scripts?.prepare ?? "";
  assert(
    !prepareScript.includes("install-hooks") && !prepareScript.includes("hooksPath"),
    "package.json scripts.prepare must not auto-install git hooks or mutate git core.hooksPath for contributors",
  );
  const miseToml = readRepoFile("mise.toml");
  assert(
    !/\[hooks\][\s\S]*?install-hooks\.mjs/.test(miseToml),
    "mise.toml must not auto-install git hooks on directory enter; keep `mise run hooks:install` opt-in",
  );
  const prePushHook = readRepoFile(".githooks/pre-push");
  assert(
    prePushHook.includes("INTERLEAF_ENABLE_IOS_OTA") && prePushHook.includes("dpshde/interleaf"),
    ".githooks/pre-push must gate background iOS OTA behind explicit INTERLEAF_ENABLE_IOS_OTA opt-in and dpshde/interleaf remote check",
  );
  for (const shRel of [".githooks/pre-commit", ".githooks/pre-push", "scripts/install.sh"]) {
    execFileSync("sh", ["-n", path.join(ROOT, shRel)], { stdio: "pipe" });
  }

  // 5f-2. Third-party data & SIL OFL 1.1 font license compliance.
  const noticesPath = path.join(ROOT, "THIRD_PARTY_NOTICES.md");
  assert(fs.existsSync(noticesPath), "Missing THIRD_PARTY_NOTICES.md documenting bundled third-party datasets and fonts");
  const noticesMd = fs.readFileSync(noticesPath, "utf8");
  for (const requiredNotice of [
    "CC-BY-SA",
    "OpenScriptures",
    "CC-BY",
    "OpenBible.info",
    "CC0",
    "Berean Standard Bible",
    "SIL Open Font License 1.1",
  ]) {
    assert(
      noticesMd.includes(requiredNotice),
      `THIRD_PARTY_NOTICES.md missing required attribution/license entry '${requiredNotice}'`,
    );
  }
  const FONT_FAMILY_LABELS: Record<string, string> = {
    HelixMono: "Helix Mono",
    Literata: "Literata",
    Newsreader: "Newsreader",
    Puritan: "Puritan",
    SourceSans3: "Source Sans 3",
  };
  for (const fontDirRel of ["src/assets/fonts", "ios/Interleaf/Resources/Fonts"]) {
    const fontDirAbs = path.join(ROOT, fontDirRel);
    const entries = fs.readdirSync(fontDirAbs);
    const fontFiles = entries.filter((f) => /\.(woff2|ttf|otf)$/i.test(f));
    assert(fontFiles.length > 0, `Expected bundled fonts in ${fontDirRel}`);
    const oflPath = path.join(fontDirAbs, "OFL.txt");
    assert(fs.existsSync(oflPath), `${fontDirRel}/OFL.txt is required by SIL OFL 1.1 Section 2 for redistributed fonts`);
    const oflText = fs.readFileSync(oflPath, "utf8");
    assert(
      oflText.includes("SIL OPEN FONT LICENSE Version 1.1"),
      `${fontDirRel}/OFL.txt must contain the verbatim SIL OPEN FONT LICENSE Version 1.1 text`,
    );
    const seenPrefixes = new Set(fontFiles.map((f) => f.split("-")[0] ?? f));
    for (const prefix of seenPrefixes) {
      const label = FONT_FAMILY_LABELS[prefix] ?? prefix;
      assert(
        noticesMd.includes(label),
        `THIRD_PARTY_NOTICES.md missing font family '${label}' bundled in ${fontDirRel}`,
      );
      assert(
        oflText.includes(label) || (prefix === "SourceSans3" && oflText.includes("Reserved Font Name 'Source'")),
        `${fontDirRel}/OFL.txt missing copyright/family header for '${label}'`,
      );
    }
  }
  for (const dataName of fs.readdirSync(path.join(ROOT, "src/data")).filter((f) => f.endsWith(".json"))) {
    const head = fs.readFileSync(path.join(ROOT, "src/data", dataName), "utf8").slice(0, 512);
    if (/CC-BY/i.test(head)) {
      assert(
        noticesMd.includes(`src/data/${dataName}`),
        `src/data/${dataName} contains CC-BY/CC-BY-SA content and must be attributed in THIRD_PARTY_NOTICES.md`,
      );
    }
  }

  // 5f-3. Go CLI submodule tagging (`cli/vX.Y.Z`) and fail-closed installer checksums.
  assert(
    releaseMjs.includes("cli/v${nextVersion}") &&
      releaseMjs.includes("buildReleaseNotes") &&
      releaseMjs.includes("--allow-major") &&
      releaseMjs.includes("tMaj > cMaj && !allowMajor"),
    "scripts/release.mjs must emit Go submodule cli/vX.Y.Z tags, commit-based release notes, and refuse major X.0.0 upgrades without --allow-major",
  );
  const verifyRegistriesTs = readRepoFile("scripts/verify-registries.ts");
  assert(
    verifyRegistriesTs.includes("tags/cli/v"),
    "scripts/verify-registries.ts must verify live Go module cli/vX.Y.Z parity",
  );
  const installSh = readRepoFile("scripts/install.sh");
  const verifyFnMatch = /verify_checksum\(\)\s*\{([\s\S]*?)^\}/m.exec(installSh);
  assert(verifyFnMatch !== null, "scripts/install.sh missing verify_checksum()");
  assert(
    !verifyFnMatch[1].includes("return 0"),
    "scripts/install.sh verify_checksum() must fail closed (never silently return 0 when checksums or hash tools are missing)",
  );
  assert(
    installSh.includes("INTERLEAF_ALLOW_UNVERIFIED") && installSh.includes('elif [ "$rc" -eq 1 ]; then'),
    "scripts/install.sh must fail closed on missing/mismatched checksums without silently falling back to Go build",
  );

  // 5f-4. Pin all third-party GitHub Actions to 40-char commit SHAs across workflows and composite actions.
  const workflowFiles = [
    ...fs
      .readdirSync(path.join(ROOT, ".github/workflows"))
      .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
      .map((f) => `.github/workflows/${f}`),
    ".github/actions/setup/action.yml",
  ];
  for (const wfRel of workflowFiles) {
    const wfText = readRepoFile(wfRel);
    for (const m of wfText.matchAll(/^\s*-?\s*uses:\s*([^\s#]+)/gm)) {
      const target = m[1] ?? "";
      if (target.startsWith("./")) continue;
      assert(
        /@[0-9a-f]{40}$/.test(target),
        `${wfRel} has unpinned third-party GitHub Action '${target}' (pin to a 40-char commit SHA)`,
      );
    }
  }

  // 5f-5. Public README & index.html storefront hygiene (no stale internal copy, visible live links, notices linked).
  const rootReadme = readRepoFile("README.md");
  const readmeHead = rootReadme.split("\n").slice(0, 25).join("\n");
  assert(
    readmeHead.includes("https://interleaf.bible") && readmeHead.includes("![Interleaf"),
    "README.md must link https://interleaf.bible and show a visual preview in the top 25 lines",
  );
  assert(
    rootReadme.includes("THIRD_PARTY_NOTICES.md") && rootReadme.includes("**`ios/`**") && rootReadme.includes("**`capture/`**"),
    "README.md must reference THIRD_PARTY_NOTICES.md and document ios/ and capture/ in Repository Layout",
  );
  for (const forbidden of ["Effect UI", "tentative name", "agent-first", "mise run publish:packages", "cf workers secrets update"]) {
    assert(
      !rootReadme.toLowerCase().includes(forbidden.toLowerCase()),
      `README.md must not contain stale or internal copy '${forbidden}'`,
    );
  }
  const indexHtml = readRepoFile("index.html");
  assert(!indexHtml.includes("Effect UI"), "index.html must not contain legacy 'Effect UI' copy");
  assert(
    !/^translation BSB$/m.test(indexHtml),
    "index.html fallback .leaf example must use canonical [tr BSB] rather than deprecated top-level `translation BSB`",
  );

  // 5f-6. Config boundary: zero hardcoded personal production IDs, domains, or Apple Team IDs in tracked configs/scripts.
  const cfConfig = readRepoFile("cloudflare.config.ts");
  for (const forbidden of [
    "a11255b0-2b5a-4174-9148-4c96be0d3a2a",
    "selah-vault-auth",
    "interleaf.bible",
    "account.route.bible",
    "vault.selah.tools",
    "sync.selah.tools",
    '"interleaf-ota"',
    '"interleaf-library"',
    '"route-bible"',
  ]) {
    assert(
      !cfConfig.includes(forbidden),
      `cloudflare.config.ts must read personal deployment bindings from env vars rather than hardcoding '${forbidden}'`,
    );
  }
  const captureCfConfig = readRepoFile("capture/cloudflare.config.ts");
  for (const forbidden of ["capture.interleaf.bible", 'worker: "interleaf"']) {
    assert(
      !captureCfConfig.includes(forbidden),
      `capture/cloudflare.config.ts must read personal deployment bindings from env vars rather than hardcoding '${forbidden}'`,
    );
  }
  assert(
    !readRepoFile("scripts/e2e-live-edge.ts").includes("a11255b0-2b5a-4174-9148-4c96be0d3a2a"),
    "scripts/e2e-live-edge.ts must read INTERLEAF_AUTH_D1_ID from env rather than hardcoding a production D1 UUID",
  );
  for (const iosRel of [
    "ios/Interleaf.xcodeproj/project.pbxproj",
    "scripts/generate-ios-xcodeproj.py",
    "scripts/ios-ship.sh",
    "ios-raw/InterleafRaw.xcodeproj/project.pbxproj",
    "scripts/generate-ios-raw-xcodeproj.py",
    "scripts/ios-raw-ship.sh",
  ]) {
    const iosSrc = readRepoFile(iosRel);
    assert(
      !iosSrc.includes("467UZHSCC3"),
      `${iosRel} must not hardcode personal Apple DEVELOPMENT_TEAM '467UZHSCC3'`,
    );
    assert(
      !iosSrc.includes("dev.dpshade.interleaf"),
      `${iosRel} must not hardcode personal bundle identifier 'dev.dpshade.interleaf'`,
    );
  }
  const envExamplePath = path.join(ROOT, ".env.example");
  assert(fs.existsSync(envExamplePath), "Missing .env.example documenting config-boundary env vars");
  const envExample = fs.readFileSync(envExamplePath, "utf8");
  for (const envVar of [
    "INTERLEAF_WORKER_NAME",
    "INTERLEAF_DOMAINS",
    "INTERLEAF_AUTH_D1_NAME",
    "INTERLEAF_AUTH_D1_ID",
    "INTERLEAF_OTA_R2_BUCKET",
    "INTERLEAF_LIBRARY_R2_BUCKET",
    "INTERLEAF_ROUTE_BIBLE_WORKER",
    "INTERLEAF_CAPTURE_DOMAINS",
    "INTERLEAF_VAULT_WORKER",
    "INTERLEAF_CAPTURE_EMAIL_DOMAIN",
    "VITE_ACCOUNT_ORIGIN",
    "IOS_TEAM_ID",
    "IOS_BUNDLE_ID",
    "IOS_OTA_R2_BUCKET",
    "IOS_OTA_CF_URL",
    "INTERLEAF_ENABLE_IOS_OTA",
  ]) {
    assert(
      envExample.includes(`${envVar}=`),
      `.env.example missing documented config-boundary variable '${envVar}'`,
    );
  }
  // Self-hosted web auth origin must resolve to window.location.origin on custom domains
  assert(
    resolveAccountOrigin({ hostname: "interleaf.bible", origin: "https://interleaf.bible" }) ===
      "https://account.route.bible" &&
      isRouteBibleHosted("interleaf.bible") === true &&
      accountProviderLabel("interleaf.bible") === "route.bible",
    "resolveAccountOrigin must preserve account.route.bible on first-party interleaf.bible",
  );
  assert(
    resolveAccountOrigin({ hostname: "study.example.org", origin: "https://study.example.org" }) ===
      "https://study.example.org" &&
      isRouteBibleHosted("study.example.org") === false &&
      accountProviderLabel("study.example.org") === "Interleaf",
    "resolveAccountOrigin must resolve to self-hosted origin on custom domains",
  );
  assert(
    resolveAccountOrigin({ hostname: "localhost", origin: "http://localhost:4179" }) ===
      "http://localhost:4179" &&
      isRouteBibleHosted("localhost") === false,
    "resolveAccountOrigin must resolve to localhost origin in local dev",
  );

  // 5f-7. Production user-data durability & schema/binding immutability invariants.
  // Renaming UserLeafDO, dropping storage: "sqlite", mutating applied migrations, or
  // dropping DO SQLite tables can orphan or destroy live production user archives.
  assert(
    /UserLeafDO\s*:\s*exports\.durableObject\(\s*\{\s*storage\s*:\s*["']sqlite["']\s*\}\s*\)/.test(cfConfig),
    "cloudflare.config.ts must preserve `UserLeafDO: exports.durableObject({ storage: \"sqlite\" })`",
  );
  assert(
    /USER_LEAFS\s*:\s*bindings\.durableObject\(\s*\{\s*worker\s*:\s*WORKER_NAME\s*,\s*exportName\s*:\s*["']UserLeafDO["']\s*\}\s*\)/.test(
      cfConfig,
    ),
    "cloudflare.config.ts must preserve `USER_LEAFS` Durable Object binding targeting `UserLeafDO`",
  );
  assert(
    /DB\s*:\s*bindings\.d1\(\s*\{/.test(cfConfig),
    "cloudflare.config.ts must preserve the `DB` D1 auth directory binding",
  );

  const appliedMigrations: Record<string, string> = {
    "0001_auth.sql": "12f75763d44a50e0dcf04c018f7df0eff9c170358e68b93fa47ce0adc4217611",
    "0002_rate_limits.sql": "311a36bdba07f527207503322e9625eb62912b8a3cf2e55b26c8ed51cec543b0",
    "0003_passkey_name.sql": "6b15654ffdc613b05f2ce4135d1fad857f1fc8cfec4c087b5585e0dbf768e9a1",
    "0004_auth_indexes.sql": "fa3d7c9c50106a8f5545f197698743f38c7c1422718d5c90c69cdd3ba0269af4",
    "0005_google_auth.sql": "6a0379b97ca6b21a1c6ae7d5513681f75629e42851ecf0fc803bcd83dad42ffb",
    "0006_reading_circles.sql": "8f25871d5a2dc2b2d3546fee7f9e033e98f996b0807e8d236e649fb9a344def5",
    "0007_ssh_keys.sql": "ec6735bd03179c23a13c70788c8ecc46af4c11442b0e6ac68cd077160961b684",
  };
  const migrationsDir = path.join(ROOT, "migrations");
  assert(fs.existsSync(migrationsDir), "Missing migrations/ directory");
  const migrationFiles = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const [name, expectedSha] of Object.entries(appliedMigrations)) {
    const migPath = path.join(migrationsDir, name);
    assert(fs.existsSync(migPath), `Already-applied D1 migration deleted: migrations/${name}`);
    const actualSha = crypto.createHash("sha256").update(fs.readFileSync(migPath)).digest("hex");
    assert(
      actualSha === expectedSha,
      `Already-applied D1 migration modified: migrations/${name} (expected ${expectedSha.slice(0, 12)}, got ${actualSha.slice(0, 12)}). Add a new numbered migration instead.`,
    );
  }
  const destructiveSqlPatterns: Array<{ label: string; re: RegExp }> = [
    { label: "DROP TABLE", re: /\bDROP\s+TABLE\b/i },
    { label: "DROP COLUMN", re: /\bDROP\s+COLUMN\b/i },
    { label: "TRUNCATE", re: /\bTRUNCATE\b/i },
    { label: "ALTER TABLE ... RENAME", re: /\bALTER\s+TABLE\b[\s\S]*?\bRENAME\b/i },
    { label: "DELETE FROM users/passkeys/ssh_keys", re: /\bDELETE\s+FROM\s+(?:users|passkeys|ssh_keys)\b/i },
  ];
  for (const name of migrationFiles) {
    const rawSql = fs.readFileSync(path.join(migrationsDir, name), "utf8");
    if (/--\s*allow-destructive-migration:\s*ADR-\d+/i.test(rawSql)) continue;
    const strippedSql = rawSql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const rule of destructiveSqlPatterns) {
      assert(
        !rule.re.test(strippedSql),
        `Destructive SQL (${rule.label}) forbidden in migrations/${name} without explicit '-- allow-destructive-migration: ADR-NNNN' justification`,
      );
    }
  }

  const userLeafSrc = readRepoFile("worker/user-leaf.ts");
  for (const table of [
    "leaf_meta",
    "tokens",
    "leaf_revs",
    "leaf_ops",
    "sidecar_events",
    "compat_v2_events",
    "cold_backup_diffs",
    "live_shares",
  ]) {
    assert(
      new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`).test(userLeafSrc),
      `worker/user-leaf.ts must preserve durable SQLite table '${table}' in ensureSchema()`,
    );
  }
  assert(
    !/\bDROP\s+TABLE\b/i.test(userLeafSrc),
    "worker/user-leaf.ts must never execute DROP TABLE on live UserLeafDO SQLite storage",
  );
  for (const metaKey of [
    '"source"',
    '"rev"',
    '"leaf_rev"',
    '"user_id"',
    '"pre_shrink_backup_source"',
    '"pre_shrink_backup_meta"',
  ]) {
    assert(
      userLeafSrc.includes(metaKey),
      `worker/user-leaf.ts must preserve persistent leaf_meta key ${metaKey}`,
    );
  }
  const coldBackupSrc = readRepoFile("worker/cold-backup.ts");
  assert(
    coldBackupSrc.includes('"cold_backup_v1"'),
    "worker/cold-backup.ts must preserve persistent leaf_meta key \"cold_backup_v1\"",
  );

  // 5f-8. Supply-chain & toolchain drift enforcement across Dockerfiles, shard hydrator, and CI/release workflows.
  // Requires @sha256 digests on all Dockerfile FROM base images, sha256sum -c on curl/wget binary downloads,
  // a pinned 40-char commit SHA for dpshde/interleaf-library synced with scripts/sync-ql-shards.mjs,
  // and single-sourced toolchain version/SHA alignment across CI, release.yml, and Dockerfiles.
  {
    const contractSrc = readRepoFile("scripts/library-contract.mjs");
    const libShaMatch = /export\s+const\s+INTERLEAF_LIBRARY_COMMIT_SHA\s*=\s*"([0-9a-f]{40})"/.exec(contractSrc);
    assert(
      Boolean(libShaMatch),
      "scripts/library-contract.mjs must export INTERLEAF_LIBRARY_COMMIT_SHA pinned to a 40-char lowercase hex commit SHA",
    );
    const pinnedLibSha = libShaMatch![1]!;

    const syncShardsSrc = readRepoFile("scripts/sync-ql-shards.mjs");
    assert(
      syncShardsSrc.includes("INTERLEAF_LIBRARY_COMMIT_SHA"),
      "scripts/sync-ql-shards.mjs must reference INTERLEAF_LIBRARY_COMMIT_SHA from scripts/library-contract.mjs",
    );

    assert(
      !fs.existsSync(path.join(ROOT, "containers/blood-ql")),
      "containers/blood-ql must stay removed; container QL server must link single-source crates/interleaf-core (ADR 0003 / ADR 0014)",
    );

    const findDockerfiles = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (
          entry.name === "node_modules" ||
          entry.name === ".git" ||
          entry.name === "dist" ||
          entry.name === "target" ||
          entry.name === ".cloudflare" ||
          entry.name === "public" ||
          entry.name === "exports"
        ) {
          continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          out.push(...findDockerfiles(full));
        } else if (/^Dockerfile(?:\..+)?$/.test(entry.name)) {
          out.push(path.relative(ROOT, full).replace(/\\/g, "/"));
        }
      }
      return out.sort();
    };

    const dockerfiles = findDockerfiles(ROOT);
    assert(
      dockerfiles.includes("containers/library-ql/Dockerfile") && dockerfiles.includes("cli/Dockerfile.ssh"),
      `Expected containers/library-ql/Dockerfile and cli/Dockerfile.ssh in discovered Dockerfiles; got ${dockerfiles.join(", ")}`,
    );

    const parseMinorTuple = (ver: string): [number, number] => {
      const m = /^(\d+)\.(\d+)/.exec(ver.trim());
      assert(Boolean(m), `Invalid semver tuple: ${ver}`);
      return [Number(m![1]), Number(m![2])];
    };
    const gteMinor = (a: [number, number], b: [number, number]): boolean =>
      a[0] > b[0] || (a[0] === b[0] && a[1] >= b[1]);

    for (const dfRel of dockerfiles) {
      const dfSrc = readRepoFile(dfRel);
      const stageAliases = new Set<string>(["scratch"]);
      for (const rawLine of dfSrc.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const fromMatch = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
        if (fromMatch) {
          const imageRef = fromMatch[1]!;
          const alias = fromMatch[2];
          if (!stageAliases.has(imageRef)) {
            assert(
              /@sha256:[0-9a-f]{64}$/.test(imageRef),
              `${dfRel}: FROM base image '${imageRef}' must be pinned with an immutable @sha256:<64-hex> digest`,
            );
          }
          if (alias) stageAliases.add(alias);
        }
      }

      // Every curl/wget binary or archive download in a Dockerfile must verify sha256sum -c
      const logicalLines = dfSrc.replace(/\\\r?\n/g, " ").split(/\r?\n/);
      for (const logical of logicalLines) {
        if (
          /\b(?:curl|wget)\b/.test(logical) &&
          /https?:\/\/[^\s"']*(?:\.tar\.gz|\.tgz|\.zip|\.deb|\.rpm|\/releases\/download\/)/i.test(logical)
        ) {
          assert(
            /\b(?:sha256sum|shasum\s+-a\s+256)\s+-c\b/.test(logical),
            `${dfRel}: binary/archive download via curl/wget must verify checksum with 'sha256sum -c'`,
          );
        }
      }

      // Any reference to dpshde/interleaf-library must pin the exact 40-char INTERLEAF_LIBRARY_COMMIT_SHA
      if (dfSrc.includes("interleaf-library")) {
        assert(
          !/--branch\s+(?:main|master)\b|refs\/heads\/(?:main|master)/i.test(dfSrc),
          `${dfRel}: floating branch checkout of interleaf-library is forbidden; pin exact 40-char commit SHA`,
        );
        assert(
          dfSrc.includes(`INTERLEAF_LIBRARY_SHA=${pinnedLibSha}`),
          `${dfRel}: must pin ARG INTERLEAF_LIBRARY_SHA=${pinnedLibSha} synced with scripts/library-contract.mjs & scripts/sync-ql-shards.mjs`,
        );
      }
    }

    // Check workflow binary downloads & single-sourced toolchain alignment across ci.yml, release.yml, and Dockerfiles
    const ciYml = readRepoFile(".github/workflows/ci.yml");
    const releaseYml = readRepoFile(".github/workflows/release.yml");
    const iosYml = readRepoFile(".github/workflows/ios-testflight.yml");
    const setupActionYml = readRepoFile(".github/actions/setup/action.yml");

    for (const [wfRel, wfSrc] of [
      [".github/workflows/ci.yml", ciYml],
      [".github/workflows/release.yml", releaseYml],
      [".github/workflows/ios-testflight.yml", iosYml],
    ] as const) {
      const steps = wfSrc.split(/\n\s*-\s+name:/);
      for (const step of steps) {
        if (
          /\b(?:curl|wget)\b/.test(step) &&
          /https?:\/\/[^\s"']*(?:\.tar\.gz|\.tgz|\.zip|\.deb|\.rpm|\/releases\/download\/)/i.test(step)
        ) {
          assert(
            /\b(?:sha256sum|shasum\s+-a\s+256)\s+-c\b/.test(step),
            `${wfRel}: curl/wget archive/binary download step must verify checksum with 'sha256sum -c'`,
          );
        }
      }
    }

    // Blood toolchain version & SHA-256 must match across ci.yml and release.yml
    const ciBloodVer = /BLOOD_VER="(\d+\.\d+\.\d+)"/.exec(ciYml)?.[1];
    const relBloodVer = /BLOOD_VER="(\d+\.\d+\.\d+)"/.exec(releaseYml)?.[1];
    const ciBloodSha = /BLOOD_SHA="([0-9a-f]{64})"/.exec(ciYml)?.[1];
    const relBloodSha = /BLOOD_SHA="([0-9a-f]{64})"/.exec(releaseYml)?.[1];
    assert(
      Boolean(ciBloodVer && relBloodVer && ciBloodVer === relBloodVer),
      `BLOOD_VER drift between ci.yml (${ciBloodVer}) and release.yml (${relBloodVer})`,
    );
    assert(
      Boolean(ciBloodSha && relBloodSha && ciBloodSha === relBloodSha),
      `BLOOD_SHA drift between ci.yml (${ciBloodSha}) and release.yml (${relBloodSha})`,
    );

    // dtolnay/rust-toolchain action SHA must be identical across all workflows & composite actions
    const rustActionShas = new Set<string>();
    for (const wfSrc of [ciYml, releaseYml, iosYml, setupActionYml]) {
      for (const m of wfSrc.matchAll(/dtolnay\/rust-toolchain@([0-9a-f]{40})/g)) {
        rustActionShas.add(m[1]!);
      }
    }
    assert(
      rustActionShas.size === 1,
      `dtolnay/rust-toolchain SHA drifted across workflows/actions: ${[...rustActionShas].join(", ")}`,
    );

    // Rust Dockerfile version must satisfy crates/Cargo.toml rust-version
    const cargoToml = readRepoFile("crates/Cargo.toml");
    const minRustVer = /rust-version\s*=\s*"([^"]+)"/.exec(cargoToml)?.[1];
    const qlDf = readRepoFile("containers/library-ql/Dockerfile");
    const dfRustVer = /FROM\s+(?:--platform=\S+\s+)?rust:(\d+\.\d+)/i.exec(qlDf)?.[1];
    assert(
      Boolean(minRustVer && dfRustVer && gteMinor(parseMinorTuple(dfRustVer!), parseMinorTuple(minRustVer!))),
      `containers/library-ql/Dockerfile rust:${dfRustVer} must satisfy crates/Cargo.toml rust-version ${minRustVer}`,
    );

    // Go Dockerfile version must satisfy cli/go.mod go directive
    const goMod = readRepoFile("cli/go.mod");
    const minGoVer = /^go\s+(\d+\.\d+)/m.exec(goMod)?.[1];
    const sshDf = readRepoFile("cli/Dockerfile.ssh");
    const dfGoVer = /FROM\s+(?:--platform=\S+\s+)?golang:(\d+\.\d+)/i.exec(sshDf)?.[1];
    assert(
      Boolean(minGoVer && dfGoVer && gteMinor(parseMinorTuple(dfGoVer!), parseMinorTuple(minGoVer!))),
      `cli/Dockerfile.ssh golang:${dfGoVer} must satisfy cli/go.mod go ${minGoVer}`,
    );
  }
}

// 6. Runtime single-source-of-truth checks via WASM bridge.
await initInterleafWasm();
const counts = getEngVerseCounts();
const bookCount = Object.keys(counts).length;
assert(bookCount === 85, `Expected 85 canonical eng.vrs books (66 Protestant + 19 DC), got ${bookCount}`);

const catalog = getBooksCatalog();
assert(catalog.length === 85, `Expected 85 books from wasm_books_catalog, got ${catalog.length}`);
assert(catalog[0]?.code === "GEN" && catalog[84]?.code === "DAG", "Expected canonical GEN..DAG catalog order");

const mat12 = engMaxVerse("MAT", 12);
assert(mat12 === 50, `Expected Matthew 12 verse count to be 50, got ${mat12}`);
assert(counts.MAT?.length === 28, `Expected MAT to have 28 chapters, got ${counts.MAT?.length}`);
assert(engMaxVerse("GEN", 1) === 31, `Expected GEN 1 = 31, got ${engMaxVerse("GEN", 1)}`);
assert(engMaxVerse("PSA", 119) === 176, `Expected PSA 119 = 176, got ${engMaxVerse("PSA", 119)}`);
assert(engMaxVerse("REV", 22) === 21, `Expected REV 22 = 21, got ${engMaxVerse("REV", 22)}`);
assert(engMaxVerse("MAT", 29) === null, "Expected MAT 29 to be out of range (null)");

const mutated = callWasm(
  "wasm_apply_mutation",
  JSON.stringify({
    op: "applyGuiMark",
    source: "by human:dylan\n",
    ref: "ROM.8.1",
    style: "gold",
    actor: "human:dylan",
  }),
);
assert(mutated.includes("@ROM.8.1\n  mark gold"), "wasm_apply_mutation must produce canonical mark block");

const incrementalCombined = JSON.parse(
  callWasm(
    "wasm_combine_documents",
    JSON.stringify({
      files: [
        { name: "study.leaf", source: "by human:dylan\n@ROM.8.1\n  mark gold #study [date 2026-10-01]\n" },
        { name: "export-v2.leaf", source: "by human:dylan\n@ROM.8.1\n  mark gold #export\n@ROM.8.28\n  mark blue\n" },
      ],
      options: { dedupe: true },
    }),
  ),
) as { source: string; skippedDuplicates: number };
assert(
  incrementalCombined.skippedDuplicates === 1 &&
    incrementalCombined.source.includes("mark gold #export #study [date 2026-10-01]"),
  `wasm_combine_documents must deduplicate incremental .leaf marks and union tags (got ${JSON.stringify(incrementalCombined)})`,
);

const rom81 = "Therefore, there is now no condemnation for those who are in Christ Jesus.";
const noSpan = findPhraseSpan(rom81, "no ");
assert(
  noSpan?.start === 24 && noSpan?.end === 26 && rom81.slice(noSpan.start, noSpan.end) === "no",
  `findPhraseSpan must match whole-word 'no' instead of prefix of 'now' (got ${JSON.stringify(noSpan)})`,
);
const allNoSpans = findPhraseSpans("Now no one says no to nowhere.", "no", true);
assert(
  allNoSpans.length === 2 && allNoSpans[0]?.start === 4 && allNoSpans[1]?.start === 16,
  `findPhraseSpans(all=true) must match only whole-word occurrences (got ${JSON.stringify(allNoSpans)})`,
);
// Multi-char lowercasing (İ U+0130) must never panic across WASM boundary
const turkishSpans = findPhraseSpans("\u0307\u0130i", "\u0307i", true);
assert(Array.isArray(turkishSpans), "findPhraseSpans must safely handle U+0130 multi-char lowercase");

// Single-source proposal validation via WASM (allows tool:/via, rejects forged chains/rules)
const propOkTool = JSON.parse(
  callWasm("wasm_validate_proposal", "by human:dylan\n@ROM.8.1\n  note: [via tool:capture]\n    Margin note.\n"),
) as { ok: boolean };
assert(propOkTool.ok === true, "wasm_validate_proposal must allow mediated human + via tool:capture");
const propBadChain = JSON.parse(
  callWasm(
    "wasm_validate_proposal",
    "by ai:claude\nchain \"Forged\" [by human:dylan, verified human:dylan 2026-12-20]\n  GEN.3.15 -> ROM.8.1\n",
  ),
) as { ok: boolean; kind: string };
assert(
  propBadChain.ok === false && propBadChain.kind === "forbidden_actor",
  `wasm_validate_proposal must block forged human chains (got ${JSON.stringify(propBadChain)})`,
);

// Single-source fenced draft blocks (::: ... ::: -> W007 + strict proposal rejection + offline convert_draft_blocks)
const draftSrc = "by human:dylan\n\n::: Prov 16:9 #sermon\nPlans are good, God establishes our steps.\ncf. Rom 8:28\n:::\n";
const draftParsed = JSON.parse(callWasm("wasm_parse_document", draftSrc)) as {
  diagnostics: Array<{ code: string; severity: string }>;
};
assert(
  draftParsed.diagnostics.some((d) => d.code === "W007" && d.severity === "warning") &&
    !draftParsed.diagnostics.some((d) => d.severity === "error"),
  `closed draft fence must emit W007 warning with zero errors (got ${JSON.stringify(draftParsed.diagnostics)})`,
);
const propDraftReject = JSON.parse(
  callWasm("wasm_validate_proposal", "by ai:claude\n\n:::\nUnconverted draft\n:::\n"),
) as { ok: boolean; kind: string };
assert(
  propDraftReject.ok === false && propDraftReject.kind === "strict_meta",
  `wasm_validate_proposal must reject unconverted W007 draft fences (got ${JSON.stringify(propDraftReject)})`,
);
const convertedDraft = JSON.parse(
  callWasm(
    "wasm_convert_draft_blocks",
    JSON.stringify({ source: draftSrc, activeTranslation: "BSB", today: "2026-12-20" }),
  ),
) as { source: string; preview: string; convertedBlocks: number; convertedArtifacts: number; changed: boolean };
assert(
  convertedDraft.changed &&
    convertedDraft.convertedBlocks === 1 &&
    convertedDraft.convertedArtifacts >= 2 &&
    convertedDraft.source.includes("@PRO.16.9") &&
    convertedDraft.preview.includes("@PRO.16.9") &&
    convertedDraft.source.includes("via tool:convert") &&
    convertedDraft.source.includes("xref -> ROM.8.28"),
  `wasm_convert_draft_blocks failed to convert hinted draft block (got ${JSON.stringify(convertedDraft)})`,
);
const hintedDraft = JSON.parse(
  callWasm(
    "wasm_convert_draft_blocks",
    JSON.stringify({
      source: "by human:dylan\n\n:::\nSermon takeaway on grace.\n:::\n",
      activeTranslation: "BSB",
      today: "2026-12-20",
      hint: "Rom 8:1 #sermon",
    }),
  ),
) as { source: string; preview: string; convertedBlocks: number; convertedArtifacts: number; changed: boolean };
assert(
  hintedDraft.changed &&
    hintedDraft.convertedBlocks === 1 &&
    hintedDraft.preview.includes("@ROM.8.1") &&
    hintedDraft.preview.includes("#sermon"),
  `wasm_convert_draft_blocks hint override failed (got ${JSON.stringify(hintedDraft)})`,
);

// 5f-9. Mechanical regression guards (post-mortem invariants: local dates, wire-normalized actors, CF Workers Builds Docker network)
{
  const walkFiles = (dir: string, ext: string, out: string[] = []): string[] => {
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === "node_modules" || ent.name === "dist" || ent.name === "target") continue;
        walkFiles(full, ext, out);
      } else if (ent.isFile() && ent.name.endsWith(ext)) {
        out.push(full);
      }
    }
    return out;
  };

  // (a) Browser code in `src/` must use local-time `todayIsoDate()`, never UTC `.toISOString().slice(0, 10)`
  const srcTsFiles = walkFiles(path.join(ROOT, "src"), ".ts");
  for (const file of srcTsFiles) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, "utf8");
    assert(
      !/\.toISOString\(\)\.slice\(\s*0\s*,\s*10\s*\)/.test(content),
      `${rel} must use local-time todayIsoDate() instead of UTC .toISOString().slice(0, 10)`,
    );
    // (b) Never compare decoded `header.by` directly against an actor variable without `formatActor(...)` normalization
    assert(
      !/\.header\.by\s*[!=]==?\s*(?!null\b|undefined\b|""|''|\s*$)/.test(content),
      `${rel} must normalize both sides via formatActor(...) instead of raw .header.by ===/!== comparison`,
    );
  }

  // (c) Native iOS code must never compare decoded `header.by` directly against a wire-quoted actor
  const iosSwiftFiles = walkFiles(path.join(ROOT, "ios/Interleaf"), ".swift");
  for (const file of iosSwiftFiles) {
    const rel = path.relative(ROOT, file);
    const content = fs.readFileSync(file, "utf8");
    assert(
      !/\.header\.by\s*[!=]=\s*(?!nil\b|"")/.test(content),
      `${rel} must normalize both sides via formatActor(...) instead of raw .header.by ==/!= comparison`,
    );
  }

  // (d) Cloudflare Workers Builds container deploy script must honor WRANGLER_CI_OVERRIDE_NETWORK_MODE_HOST (--network host)
  const cfDeployPath = path.join(ROOT, "scripts/cf-deploy.mjs");
  if (fs.existsSync(cfDeployPath)) {
    const cfDeploySrc = fs.readFileSync(cfDeployPath, "utf8");
    if (cfDeploySrc.includes('"docker"')) {
      assert(
        cfDeploySrc.includes("WRANGLER_CI_OVERRIDE_NETWORK_MODE_HOST") &&
          cfDeploySrc.includes('"--network"') &&
          cfDeploySrc.includes('"host"') &&
          cfDeploySrc.includes('"--provenance=false"'),
        "scripts/cf-deploy.mjs docker build must pass --provenance=false and honor WRANGLER_CI_OVERRIDE_NETWORK_MODE_HOST (--network host) for Cloudflare Workers Builds",
      );
    }
  }
}

// Curated Study Lenses single-source-of-truth parity (`library/lenses/*.leaf` <-> Web TS <-> iOS Swift)
{
  const lensCheck = Bun.spawnSync(["bun", "run", "scripts/sync-lenses.ts", "--check"], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  assert(
    lensCheck.exitCode === 0,
    `Curated Study Lenses drift check failed: ${lensCheck.stderr.toString("utf8").trim() || lensCheck.stdout.toString("utf8").trim()}`,
  );
}

console.log(
  `ALL SINGLE-SOURCE CORE CHECKS PASSED (${checks} assertions, 85 books, MAT 12 = ${mat12}, zero TS/Swift engine drift, WASM SHA-256 synced).`,
);
