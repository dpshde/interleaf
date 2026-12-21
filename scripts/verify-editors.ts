import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterleafSync } from "../packages/interleaf/index.js";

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

// 2. Single-source anti-drift: no duplicated canon/v11n tables or parser logic inside editor extensions
for (const rel of ["editors/vscode/src/extension.ts", "editors/obsidian/src/main.ts"]) {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  for (const forbidden of ["RAW_BOOKS", "Wisdom of Solomon", "eng_verse_counts", "parseRefUncached"]) {
    assert(!src.includes(forbidden), `${rel} must not duplicate Rust core symbol '${forbidden}'`);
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

// 5. Verify Obsidian CJS bundle has zero raw import.meta tokens (Electron/Obsidian CJS safety)
const obsBundle = fs.readFileSync(path.join(ROOT, "editors/obsidian/dist/main.js"), "utf8");
assert(!/\bimport\.meta\b/.test(obsBundle), "editors/obsidian/dist/main.js must not contain raw import.meta");

// 6. Verify GitHub Linguist sample .leaf files parse cleanly against single-source WASM
const engine = createInterleafSync(fs.readFileSync(path.join(ROOT, "packages/interleaf/interleaf_wasm.wasm")));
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
  `ALL EDITOR & LINGUIST CHECKS PASSED (${checks} assertions, v${rootVer}, VS Code + Obsidian bundles + WASM/grammar SHA-256 synced).`,
);
