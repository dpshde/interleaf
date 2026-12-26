#!/usr/bin/env node
/**
 * Deterministic Interleaf lockstep release driver (`mise run release -- <plan|auto|patch|minor|major|semver>`).
 *
 * Enforces every invariant mechanically so releases cannot drift, under-bump, or publish half-bumped state:
 *   0. Deterministic SemVer classifier (`plan` / `auto` / under-bump guard) comparing HEAD against the last `v*` tag
 *      across published paths, WASM/C-FFI exports, Rust mutation ops, npm/embed TS declarations, CLI subcommands,
 *      and conformance vectors (`vectors/v0.1.json`).
 *   1. Clean working tree & HEAD === origin/main (via scripts/check-deploy-safe.mjs).
 *   2. Valid next SemVer strictly newer/distinct from current version; tag `v<ver>` unused locally & on origin.
 *   3. Lockstep version bump across Cargo crates, Cargo.lock, npm, Python, Android POM, Package.swift, Go CLI, and iOS.
 *   4. Rebuilds WASM & verifies `sync:packages`, `check:v11n`, `check:pkg`, `check:embed`, `check:python`, `check:android-jni` (+ `check:swift` on macOS).
 *   5. Stages ONLY allowlisted release files, refuses if any unexpected dirty file appeared.
 *   6. Commits and pushes `HEAD:main` FIRST; only creates & pushes annotated tag `v<ver>` if `main` succeeds.
 *   7. Uploads checksum-matched SwiftPM XCFramework (macOS) and watches GitHub Actions `release.yml`.
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const RELEASE_START_MS = Date.now();
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const ALLOWED_RELEASE_PATHS = [
  "package.json",
  "Package.swift",
  "packages/interleaf/package.json",
  "packages/interleaf-embed/package.json",
  "packages/interleaf/LICENSE",
  "packages/interleaf-embed/LICENSE",
  "packages/python/pyproject.toml",
  "packages/python/LICENSE",
  "packages/android/pom.xml",
  "packages/android/LICENSE",
  "packages/blood/package.blood",
  "packages/blood/LICENSE",
  "packages/blood/README.md",
  "crates/Cargo.toml",
  "crates/Cargo.lock",
  "crates/interleaf-import/Cargo.toml",
  "ios/Interleaf.xcodeproj/project.pbxproj",
  "cli/cmd/interleaf/main.go",
  "cli/leaf/interleaf_wasm.wasm.gz",
  "cli/internal/bible/search-pack.json.gz",
  "editors/vscode/package.json",
  "editors/obsidian/manifest.json",
  "editors/obsidian/versions.json",
  "editors/obsidian/package.json",
  "server.json",
  "README.md",
  "packages/swift/README.md",
  "packages/android/README.md",
];

const PUBLISHED_PREFIXES = [
  "crates/Cargo.toml",
  "crates/interleaf-core/",
  "crates/interleaf-import/",
  "crates/interleaf-wasm/",
  "crates/interleaf-ffi/",
  "packages/interleaf/",
  "packages/interleaf-embed/",
  "packages/python/",
  "packages/swift/Sources/",
  "packages/swift/README.md",
  "packages/android/",
  "packages/blood/",
  "Package.swift",
  "cli/",
];

const BUMP_RANK = { none: 0, patch: 1, minor: 2, major: 3 };

function usage(exitCode = 1) {
  console.error(
    [
      "Usage: mise run release -- <plan|notes|auto|patch|minor|major|X.Y.Z> [--dry-run] [--no-watch] [--allow-breaking] [--allow-major] [--allow-underbump] [--base <ref>] [--tag <vX.Y.Z>]",
      "",
      "Examples:",
      "  mise run release -- plan              # inspect diff since last tag and print exact recommended SemVer bump",
      "  mise run release -- notes             # render deterministic Old Growth GitHub Release notes to stdout",
      "  mise run release -- auto --dry-run    # preview automatic deterministic release without changing git",
      "  mise run release -- auto              # compute bump (none/patch/minor), verify, push main + tag, watch CI",
      "  mise run release -- patch             # explicit patch (refuses if public APIs were added or removed)",
    ].join("\n"),
  );
  process.exit(exitCode);
}

function parseArgs(argv) {
  let spec = null;
  let dryRun = false;
  let watch = true;
  let allowBreaking = false;
  let allowMajor = false;
  let allowUnderbump = false;
  let baseRef = null;
  let tagRef = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run" || a === "-n") dryRun = true;
    else if (a === "--no-watch") watch = false;
    else if (a === "--allow-breaking") allowBreaking = true;
    else if (a === "--allow-major") allowMajor = true;
    else if (a === "--allow-underbump") allowUnderbump = true;
    else if (a === "--base") baseRef = argv[++i] ?? "";
    else if (a.startsWith("--base=")) baseRef = a.slice("--base=".length);
    else if (a === "--tag") tagRef = argv[++i] ?? "";
    else if (a.startsWith("--tag=")) tagRef = a.slice("--tag=".length);
    else if (a === "--help" || a === "-h") usage(0);
    else if (!a.startsWith("-") && spec === null) spec = a;
    else {
      console.error(`[release] Unknown or duplicate argument: ${a}`);
      usage(1);
    }
  }
  if (!spec) usage(1);
  return { spec, dryRun, watch, allowBreaking, allowMajor, allowUnderbump, baseRef, tagRef };
}

function parseSemverTuple(ver) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(ver || "");
  if (!m) throw new Error(`Cannot parse non-semver version: "${ver}"`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function bumpSemver(current, spec) {
  const [major, minor, patch] = parseSemverTuple(current);
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  return spec;
}

function inferBumpKind(current, target) {
  const [cMaj, cMin, cPat] = parseSemverTuple(current);
  const [tMaj, tMin, tPat] = parseSemverTuple(target);
  if (tMaj > cMaj) return "major";
  if (tMaj === cMaj && tMin > cMin) return "minor";
  if (tMaj === cMaj && tMin === cMin && tPat > cPat) return "patch";
  return "none";
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    ...opts,
  });
}

function fmtElapsed(ms) {
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m${s}s`;
}

function runAsync(label, cmd, args, opts = {}) {
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: ROOT,
      stdio: "inherit",
      ...opts,
    });
    child.on("error", (err) => reject(new Error(`${label} failed to start: ${err.message}`)));
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve(Date.now() - t0);
      } else {
        reject(new Error(`${label} exited with ${signal ? `signal ${signal}` : `code ${code}`}`));
      }
    });
  });
}

function capture(cmd, args) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function readGitFile(ref, relPath) {
  try {
    return execFileSync("git", ["show", `${ref}:${relPath}`], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    return null;
  }
}

function extractDtsExports(dts, targetSet) {
  for (const m of dts.matchAll(/^export\s+(?:declare\s+)?(?:type|interface|function|const|class)\s+([A-Za-z0-9_]+)/gm)) {
    targetSet.add(m[1]);
  }
  for (const m of dts.matchAll(/^export\s+(?:type\s+)?\{([^}]+)\}/gm)) {
    for (const part of m[1].split(",")) {
      const cleaned = part.replace(/\/\/.*$/gm, "").trim();
      if (!cleaned) continue;
      const asMatch = /\bas\s+([A-Za-z0-9_]+)$/.exec(cleaned);
      const ident = asMatch ? asMatch[1] : /^(?:type\s+)?([A-Za-z0-9_]+)/.exec(cleaned)?.[1];
      if (ident) targetSet.add(ident);
    }
  }
}

function isPublishedPath(relPath) {
  return PUBLISHED_PREFIXES.some((p) => (p.endsWith("/") ? relPath.startsWith(p) : relPath === p));
}

function extractContracts(readFn) {
  const sets = {
    wasm: new Set(),
    ffi: new Set(),
    mutationOps: new Set(),
    npmApi: new Set(),
    embedApi: new Set(),
    bloodApi: new Set(),
    cliBin: new Set(),
    cliCmds: new Set(),
  };

  const wasmRs = readFn("crates/interleaf-wasm/src/lib.rs") ?? "";
  for (const m of wasmRs.matchAll(/pub extern "C" fn (wasm_[a-z0-9_]+)/g)) sets.wasm.add(m[1]);

  const ffiHdr = readFn("crates/interleaf-ffi/include/interleaf_ffi.h") ?? "";
  for (const m of ffiHdr.matchAll(/\b(interleaf_[a-z0-9_]+)\s*\(/g)) sets.ffi.add(m[1]);

  const mutRs = readFn("crates/interleaf-core/src/mutations.rs") ?? "";
  const mutStart = mutRs.indexOf("pub fn apply_mutation_json_with_corpus");
  if (mutStart >= 0) {
    for (const m of mutRs.slice(mutStart).matchAll(/^\s+"([a-zA-Z0-9_]+)"\s*=>/gm)) {
      sets.mutationOps.add(m[1]);
    }
  }

  const npmDts = readFn("packages/interleaf/index.d.ts") ?? "";
  extractDtsExports(npmDts, sets.npmApi);
  const engStart = npmDts.indexOf("export interface InterleafEngine {");
  if (engStart >= 0) {
    const engEnd = npmDts.indexOf("\n}", engStart);
    const body = engEnd > engStart ? npmDts.slice(engStart, engEnd) : npmDts.slice(engStart);
    for (const m of body.matchAll(/^\s{2}([a-zA-Z0-9_]+)\s*\(/gm)) {
      sets.npmApi.add(`InterleafEngine.${m[1]}`);
    }
  }

  const embedDts = readFn("packages/interleaf-embed/index.d.ts") ?? "";
  extractDtsExports(embedDts, sets.embedApi);

  const bloodLib = readFn("packages/blood/lib.blood") ?? "";
  for (const m of bloodLib.matchAll(/^pub\s+(?:fn|struct|enum|type)\s+([a-zA-Z0-9_]+)/gm)) {
    sets.bloodApi.add(m[1]);
  }

  const interleafCliGo = readFn("cli/cmd/interleaf/main.go");
  const legacyLeafCliGo = readFn("cli/cmd/leaf/main.go");
  if (interleafCliGo !== null) sets.cliBin.add("interleaf");
  if (legacyLeafCliGo !== null) sets.cliBin.add("leaf");
  const cliGo = interleafCliGo ?? legacyLeafCliGo ?? "";
  const mainStart = cliGo.indexOf("switch cmd {");
  if (mainStart >= 0) {
    const mainEnd = cliGo.indexOf("\n\tdefault:", mainStart);
    const block = mainEnd > mainStart ? cliGo.slice(mainStart, mainEnd) : cliGo.slice(mainStart, mainStart + 2500);
    for (const m of block.matchAll(/^\s+case\s+([^:]+):/gm)) {
      for (const s of m[1].matchAll(/"([a-z0-9_-]+)"/g)) sets.cliCmds.add(s[1]);
    }
  }

  const validDocVectorIds = new Set();
  const vecRaw = readFn("vectors/v0.1.json");
  if (vecRaw) {
    try {
      const vec = JSON.parse(vecRaw);
      for (const d of vec.documents ?? []) {
        if ((d.expectErrors ?? []).length === 0 && d.id) validDocVectorIds.add(d.id);
      }
    } catch {
      // ignore malformed JSON in historical ref
    }
  }

  return { sets, validDocVectorIds };
}

function classifyRelease(explicitBaseRef, currentVersion) {
  let baseTag = explicitBaseRef;
  if (!baseTag) {
    try {
      baseTag = capture("git", ["describe", "--tags", "--abbrev=0", "--match", "v*"]);
    } catch {
      return {
        baseTag: null,
        changedPublished: [],
        added: [],
        removed: [],
        brokenVectors: [],
        isBreaking: false,
        bump: "patch",
        reason: "No prior v* tag found; defaulting to patch.",
      };
    }
  }

  let changedAll;
  try {
    changedAll = capture("git", ["diff", "--name-only", `${baseTag}..HEAD`])
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    fail(`Invalid base ref "${baseTag}" (not resolvable by git).`);
  }
  const changedPublished = changedAll.filter(isPublishedPath);

  const before = extractContracts((p) => readGitFile(baseTag, p));
  const after = extractContracts((p) => readGitFile("HEAD", p));

  const added = [];
  const removed = [];
  for (const surface of Object.keys(before.sets)) {
    for (const sym of after.sets[surface]) {
      if (!before.sets[surface].has(sym)) added.push(`${surface}:${sym}`);
    }
    for (const sym of before.sets[surface]) {
      if (!after.sets[surface].has(sym)) removed.push(`${surface}:${sym}`);
    }
  }

  const brokenVectors = [];
  for (const id of before.validDocVectorIds) {
    if (!after.validDocVectorIds.has(id)) brokenVectors.push(id);
  }

  const [major] = parseSemverTuple(currentVersion);
  const isBreaking = removed.length > 0 || brokenVectors.length > 0;
  let bump = "none";
  let reason = `No published package files changed since ${baseTag} (${changedAll.length} non-package file(s) changed).`;

  if (isBreaking) {
    bump = major === 0 ? "minor" : "major";
    reason =
      major === 0
        ? `Breaking contract change detected (${removed.length} removed symbol(s), ${brokenVectors.length} broken valid vector(s)) on 0.x -> minor.`
        : `Breaking contract change detected (${removed.length} removed symbol(s), ${brokenVectors.length} broken valid vector(s)) on >=1.0 -> major.`;
  } else if (added.length > 0) {
    bump = "minor";
    reason = `${added.length} backwards-compatible public symbol(s) added since ${baseTag} -> minor.`;
  } else if (changedPublished.length > 0) {
    bump = "patch";
    reason = `${changedPublished.length} published package file(s) changed since ${baseTag} with zero public API additions or removals -> patch.`;
  }

  return { baseTag, changedPublished, added, removed, brokenVectors, isBreaking, bump, reason };
}

function uncommittedPublishedFiles() {
  try {
    return execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
      .split("\n")
      .map((l) => l.slice(3).trim())
      .filter((p) => p && isPublishedPath(p));
  } catch {
    return [];
  }
}

function printPlan(plan, currentVersion) {
  console.log("");
  console.log(`[release] Deterministic SemVer Plan (${plan.baseTag ?? "no-tag"} -> HEAD, current v${currentVersion})`);
  console.log(`  Recommended bump: ${plan.bump.toUpperCase()}${plan.bump !== "none" ? ` (v${currentVersion} -> v${bumpSemver(currentVersion, plan.bump)})` : ""}`);
  console.log(`  Reason:           ${plan.reason}`);
  if (plan.changedPublished.length > 0) {
    const preview = plan.changedPublished.slice(0, 10);
    console.log(`  Published files (${plan.changedPublished.length}): ${preview.join(", ")}${plan.changedPublished.length > 10 ? `, +${plan.changedPublished.length - 10} more` : ""}`);
  }
  if (plan.added.length > 0) {
    console.log(`  Added APIs (${plan.added.length}):      ${plan.added.slice(0, 12).join(", ")}${plan.added.length > 12 ? `, +${plan.added.length - 12} more` : ""}`);
  }
  if (plan.removed.length > 0) {
    console.log(`  REMOVED APIs (${plan.removed.length}):    ${plan.removed.join(", ")}`);
  }
  if (plan.brokenVectors.length > 0) {
    console.log(`  BROKEN vectors (${plan.brokenVectors.length}):  ${plan.brokenVectors.join(", ")}`);
  }
  const dirtyPub = uncommittedPublishedFiles();
  if (dirtyPub.length > 0) {
    console.log(`  Note:             ${dirtyPub.length} uncommitted published file(s) in working tree (commit first to include in plan): ${dirtyPub.slice(0, 5).join(", ")}${dirtyPub.length > 5 ? `, +${dirtyPub.length - 5} more` : ""}`);
  }
  console.log("");
}

function fail(msg) {
  console.error(`\n[release] ERROR: ${msg}\n`);
  process.exit(1);
}

function gitRefExists(ref) {
  try {
    capture("git", ["rev-parse", "-q", "--verify", ref]);
    return true;
  } catch {
    return false;
  }
}

function resolvePreviousTag(ref) {
  try {
    return capture("git", ["describe", "--tags", "--abbrev=0", "--match", "v*", `${ref}^`]);
  } catch {
    return null;
  }
}

function buildReleaseNotes(explicitBaseTag, versionOrTag) {
  const tag = versionOrTag.startsWith("v") ? versionOrTag : `v${versionOrTag}`;
  const ver = tag.slice(1);
  const headRef = gitRefExists(`refs/tags/${tag}`) ? tag : "HEAD";
  const baseTag = explicitBaseTag || resolvePreviousTag(headRef);
  const range = baseTag && gitRefExists(baseTag) ? `${baseTag}..${headRef}` : headRef;
  let raw = "";
  try {
    raw = capture("git", ["log", range, "--no-merges", "--pretty=format:%h\t%s"]);
  } catch {
    raw = "";
  }
  const buckets = { feat: [], fix: [], perf: [], other: [] };
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const [sha, ...rest] = line.split("\t");
    const subject = rest.join("\t").trim();
    if (!subject || /^chore:\s*release v/i.test(subject)) continue;
    const entry = `- ${subject} (\`${sha}\`)`;
    if (/^feat(?:\(|:)/i.test(subject)) buckets.feat.push(entry);
    else if (/^fix(?:\(|:)/i.test(subject)) buckets.fix.push(entry);
    else if (/^perf(?:\(|:)/i.test(subject)) buckets.perf.push(entry);
    else buckets.other.push(entry);
  }
  const sections = [];
  if (buckets.feat.length) sections.push(`### Features\n${buckets.feat.join("\n")}`);
  if (buckets.fix.length) sections.push(`### Fixes\n${buckets.fix.join("\n")}`);
  if (buckets.perf.length) sections.push(`### Performance\n${buckets.perf.join("\n")}`);
  if (buckets.other.length) sections.push(`### Maintenance\n${buckets.other.join("\n")}`);
  if (sections.length === 0) {
    sections.push("### Changes\n- Lockstep release synchronization across all distribution surfaces.");
  }
  if (baseTag) {
    sections.push(`Full diff: [\`${baseTag}...${tag}\`](https://github.com/dpshde/interleaf/compare/${baseTag}...${tag})`);
  }
  sections.push(
    [
      `### Install \`${tag}\``,
      "",
      "| Platform | Install | Registry / Notes |",
      "|---|---|---|",
      `| **Rust** | \`interleaf-core = "${ver}"\` | [crates.io](https://crates.io/crates/interleaf-core/${ver}) · Part I core by default; \`features = ["full"]\` for queries/mutators/search ([\`interleaf-import\`](https://crates.io/crates/interleaf-import/${ver})) |`,
      `| **JS / TS (WASM)** | \`npm i interleaf@${ver}\` | [npm](https://www.npmjs.com/package/interleaf/v/${ver}) · zero-dep ESM + TypeScript |`,
      `| **Web Component** | \`npm i interleaf-embed@${ver}\` | [npm](https://www.npmjs.com/package/interleaf-embed/v/${ver}) · \`<interleaf-passage>\` |`,
      `| **Python** | \`pip install interleaf-core==${ver}\` | [PyPI](https://pypi.org/project/interleaf-core/${ver}/) · zero-dep universal \`ctypes\` wheels attached below |`,
      `| **Swift / Apple** | \`.package(url: "https://github.com/dpshde/interleaf", from: "${ver}")\` | SwiftPM · universal \`InterleafCore.xcframework.zip\` attached below |`,
      `| **Android / Kotlin** | \`implementation("bible.interleaf:interleaf-android:${ver}")\` | [Maven Central](https://central.sonatype.com/artifact/bible.interleaf/interleaf-android/${ver}) · 16 KB-aligned AAR attached below |`,
      `| **CLI / TUI (\`interleaf\`)** | \`mise use -g github:dpshde/interleaf@${ver}\` | Static \`darwin\`/\`linux\` tarballs + \`checksums.txt\` below, or \`curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install.sh \\| sh\` |`,
      `| **Go Library** | \`go get github.com/dpshde/interleaf/cli/leaf@${tag}\` | Pure Go (\`CGO_ENABLED=0\`) via \`wazero\` |`,
      `| **Blood** | \`blood pkg add github:dpshde/leaf-blood@${tag} --name interleaf\` | [dpshde/leaf-blood](https://github.com/dpshde/leaf-blood/releases/tag/${tag}) · pure-Blood \`caps: []\`, \`0 std.Unsafe\` Part I library (or \`github:dpshde/interleaf@${tag} --path packages/blood --name interleaf\`) |`,
    ].join("\n"),
  );
  sections.push(
    [
      "### Docs & Contracts",
      `[Build a Client](https://interleaf.bible/docs/automate/build-a-client) · [Specification (\`SPEC.md\`)](https://github.com/dpshde/interleaf/blob/${tag}/SPEC.md) · [Stability Policy](https://github.com/dpshde/interleaf/blob/${tag}/STABILITY.md) · [Conformance Vectors](https://github.com/dpshde/interleaf/blob/${tag}/vectors/v0.1.json) · [OpenAPI](https://interleaf.bible/openapi.json)`,
    ].join("\n"),
  );
  return sections.join("\n\n") + "\n";
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const { spec: rawSpec, dryRun, watch, allowBreaking, allowMajor, allowUnderbump, baseRef, tagRef } = parseArgs(process.argv.slice(2));
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const currentVersion = rootPkg.version;

if (rawSpec === "notes") {
  process.stdout.write(buildReleaseNotes(baseRef, tagRef || `v${currentVersion}`));
  process.exit(0);
}

const plan = classifyRelease(baseRef, currentVersion);

if (rawSpec === "plan") {
  printPlan(plan, currentVersion);
  process.exit(0);
}

printPlan(plan, currentVersion);

// 1. Clean working tree & HEAD === origin/main (runs BEFORE `auto` decides "none" so uncommitted work or stale branches are never silently skipped)
console.log("[release] 1/6 Checking clean trunk parity with origin/main...");
run("node", ["scripts/check-deploy-safe.mjs"]);

let spec = rawSpec;
if (spec === "auto") {
  if (plan.bump === "none") {
    console.log("[release] Nothing to release (no published package changes since last tag).");
    process.exit(0);
  }
  spec = plan.bump;
}

// 2. Compute & validate target version + breaking & under-bump safety guards
const nextVersion = bumpSemver(currentVersion, spec);
if (!SEMVER_RE.test(nextVersion)) {
  fail(`Invalid SemVer "${spec}" -> "${nextVersion}" (expected plan | auto | patch | minor | major | X.Y.Z).`);
}
if (nextVersion === currentVersion) {
  fail(`Target version ${nextVersion} matches current version ${currentVersion}.`);
}
const [cMaj, cMin, cPat] = parseSemverTuple(currentVersion);
const [tMaj, tMin, tPat] = parseSemverTuple(nextVersion);
if (tMaj < cMaj || (tMaj === cMaj && tMin < cMin) || (tMaj === cMaj && tMin === cMin && tPat < cPat)) {
  fail(`Target version ${nextVersion} is lower than current version ${currentVersion}.`);
}
if (tMaj > cMaj && !allowMajor) {
  fail(
    `Refusing major upgrade (v${currentVersion} -> v${nextVersion}): all X.0.0 major upgrades require explicit human approval. Obtain explicit approval first, then pass --allow-major.`,
  );
}
if (plan.isBreaking && !allowBreaking) {
  fail(
    `Refusing release on a BREAKING change (${plan.reason}). Inspect removed symbols / broken vectors above, then pass --allow-breaking if intentional.`,
  );
}
const chosenBump = inferBumpKind(currentVersion, nextVersion);
if (BUMP_RANK[chosenBump] < BUMP_RANK[plan.bump] && !allowUnderbump) {
  fail(
    `Requested '${rawSpec}' (${chosenBump}: v${currentVersion} -> v${nextVersion}) under-bumps the deterministic requirement '${plan.bump}'.\n` +
      `Reason: ${plan.reason}\n` +
      `Use 'mise run release -- ${plan.bump}' (or pass --allow-underbump if overriding intentionally).`,
  );
}
if (plan.bump === "none" && !dryRun) {
  console.log(`[release] WARNING: No published package files changed since ${plan.baseTag}; proceeding because '${rawSpec}' was requested explicitly.`);
}
const tag = `v${nextVersion}`;
const cliTag = `cli/v${nextVersion}`;

// 3. Ensure tags (root v* and Go submodule cli/v*) do not exist locally or on origin
console.log(`[release] 2/6 Checking tags ${tag} and ${cliTag} are unused locally and on origin...`);
for (const candidateTag of [tag, cliTag]) {
  let localTagExists = false;
  try {
    capture("git", ["rev-parse", "-q", "--verify", `refs/tags/${candidateTag}`]);
    localTagExists = true;
  } catch {
    localTagExists = false;
  }
  if (localTagExists) {
    fail(`Local tag ${candidateTag} already exists. Choose a newer version instead of reusing tags.`);
  }
  const remoteTag = capture("git", ["ls-remote", "--tags", "origin", `refs/tags/${candidateTag}`]);
  if (remoteTag.length > 0) {
    fail(`Remote tag ${candidateTag} already exists on origin. Choose a newer version instead of force-moving published tags.`);
  }
}

if (dryRun) {
  console.log("");
  console.log(`[release] DRY RUN OK — ready to release ${currentVersion} -> ${nextVersion} (${tag}, ${cliTag})`);
  console.log("  Will update lockstep files:");
  for (const rel of ALLOWED_RELEASE_PATHS) {
    if (fs.existsSync(path.join(ROOT, rel))) {
      console.log(`    - ${rel}`);
    }
  }
  console.log("  Will verify: mise run sync:packages ::: check:v11n ::: check:pkg ::: check:embed ::: check:python ::: check:android-jni ::: check:blood ::: check:editors (+ check:swift on macOS)");
  console.log(`  Will push:   origin/main, annotated tags ${tag} & ${cliTag} (triggers .github/workflows/release.yml -> CLI + npm + Python wheels + SwiftPM XCFramework + Android AAR), and synced Blood mirror dpshde/leaf-blood@${tag}`);
  console.log("");
  process.exit(0);
}

// 4. Bump versions in lockstep, then build WASM & universal SwiftPM XCFramework in parallel
console.log(`[release] 3/6 Bumping all packages ${currentVersion} -> ${nextVersion}...`);
run("node", ["scripts/sync-packages.mjs", "--version", nextVersion]);

let builtSwiftZip = null;
let hasXcodebuild = false;
if (process.platform === "darwin") {
  try {
    capture("xcodebuild", ["-version"]);
    hasXcodebuild = true;
  } catch {
    hasXcodebuild = false;
  }
}

const buildStart = Date.now();
if (hasXcodebuild) {
  console.log("[release] Building shipping WASM + universal Apple InterleafCore.xcframework.zip in parallel...");
  await Promise.all([
    runAsync("build:wasm", "bun", ["run", "build:wasm"]),
    runAsync("swift:xcframework", "bash", ["scripts/build-swift-xcframework.sh", "--release"]),
  ]);
  const shaFile = path.join(ROOT, "packages/swift/dist/InterleafCore.xcframework.zip.sha256");
  const checksum = fs.readFileSync(shaFile, "utf8").trim().split(/\s+/)[0];
  run("node", ["scripts/sync-packages.mjs", "--swift-checksum", checksum]);
  builtSwiftZip = path.join(ROOT, "packages/swift/dist/InterleafCore.xcframework.zip");
} else {
  console.log("[release] Building shipping WASM + native host cdylib in parallel...");
  await Promise.all([
    runAsync("build:wasm", "bun", ["run", "build:wasm"]),
    runAsync("ffi:host", "mise", ["run", "ffi:host"]),
  ]);
}
console.log(`[release] Native & WASM builds finished in ${fmtElapsed(Date.now() - buildStart)}.`);

console.log("[release] 4/6 Verifying lockstep, npm, Python, SwiftPM, Android JNI, Blood & editors in parallel...");
const verifyStart = Date.now();
const verifyTasks = [
  "run",
  "sync:packages",
  ":::",
  "check:v11n",
  ":::",
  "check:pkg",
  ":::",
  "check:embed",
  ":::",
  "check:python",
  ":::",
  "check:android-jni",
  ":::",
  "check:blood",
  ":::",
  "check:editors",
];
if (builtSwiftZip) {
  // Test the exact universal InterleafCore.xcframework we just zipped & checksummed
  // (never run `check:swift` / `--local` here, which would overwrite and recompile it).
  await Promise.all([
    runAsync("mise verify", "mise", verifyTasks),
    runAsync("swift test", "swift", ["test"], {
      env: { ...process.env, INTERLEAF_LOCAL_XCFRAMEWORK: "1" },
    }),
  ]);
} else {
  await runAsync("mise verify", "mise", verifyTasks);
}
console.log(`[release] Verification finished in ${fmtElapsed(Date.now() - verifyStart)}.`);

// 5. Stage only allowlisted release paths and assert no stray edits
const dirtyLines = execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], {
  cwd: ROOT,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
})
  .split("\n")
  .map((l) => l.trimEnd())
  .filter(Boolean);
const allowSet = new Set(ALLOWED_RELEASE_PATHS);
const toStage = [];
const unexpected = [];
for (const line of dirtyLines) {
  const filePath = line.slice(3).trim();
  if (allowSet.has(filePath)) toStage.push(filePath);
  else unexpected.push(line);
}
if (unexpected.length > 0) {
  fail(
    `Unexpected dirty files produced during release prep:\n${unexpected.map((l) => `  ${l}`).join("\n")}\nInspect working tree before committing.`,
  );
}
if (toStage.length === 0) {
  fail("No release files changed after version bump.");
}

console.log(`[release] 5/6 Committing ${toStage.length} release files and pushing main, then ${tag}...`);
run("git", ["add", "--", ...toStage]);
// Step 4 literally just ran sync:packages, check:v11n, check:pkg & check:embed; skip redundant pre-commit re-runs.
run("git", ["commit", "-m", `chore: release ${tag}`], {
  env: { ...process.env, SKIP_INTERLEAF_HOOKS: "1" },
});

// Push main BEFORE creating/pushing tag so a race with origin/main never leaves an orphan tag.
try {
  run("git", ["push", "origin", "HEAD:main"]);
} catch {
  fail(
    [
      "Push to origin/main was rejected (likely another commit landed on main while building).",
      `No tag ${tag} was created or pushed.`,
      "Rebase onto origin/main, verify `mise run sync:packages ::: check:pkg ::: check:embed`, then push HEAD:main and tag manually.",
    ].join("\n"),
  );
}

run("git", ["tag", "-a", tag, "-m", `Release ${tag}`]);
run("git", ["tag", "-a", cliTag, "-m", `Release Go CLI module ${cliTag}`]);
// Tag push does not need pre-push sync:packages (just verified on main push) or duplicate iOS OTA.
run("git", ["push", "origin", tag, cliTag], {
  env: { ...process.env, SKIP_INTERLEAF_HOOKS: "1" },
});

let hasGh = false;
try {
  capture("gh", ["--version"]);
  hasGh = true;
} catch {
  hasGh = false;
}

if (builtSwiftZip && hasGh) {
  const shaPath = `${builtSwiftZip}.sha256`;
  const releaseNotes = buildReleaseNotes(plan.baseTag, nextVersion);
  console.log(`[release] Publishing checksum-matched InterleafCore.xcframework.zip to GitHub Release ${tag}...`);
  let releaseExists = false;
  try {
    capture("gh", ["release", "view", tag, "-R", "dpshde/interleaf"]);
    releaseExists = true;
  } catch {
    releaseExists = false;
  }
  if (releaseExists) {
    run("gh", ["release", "upload", tag, builtSwiftZip, shaPath, "-R", "dpshde/interleaf", "--clobber"]);
  } else {
    run("gh", [
      "release",
      "create",
      tag,
      builtSwiftZip,
      shaPath,
      "-R",
      "dpshde/interleaf",
      "--title",
      `Interleaf ${tag}`,
      "--notes",
      releaseNotes,
    ]);
  }
}

if (hasGh && fs.existsSync(path.join(ROOT, "scripts/sync-blood-repo.mjs"))) {
  const bloodRepo = process.env.BLOOD_MIRROR_REPO || "dpshde/leaf-blood";
  let bloodRepoExists = false;
  try {
    capture("gh", ["repo", "view", bloodRepo, "--json", "name"]);
    bloodRepoExists = true;
  } catch {
    bloodRepoExists = false;
  }
  if (bloodRepoExists) {
    console.log(`[release] Syncing standalone Blood package mirror (${bloodRepo}@${tag})...`);
    run("node", ["scripts/sync-blood-repo.mjs", "--publish", "--repo", bloodRepo, ...(watch ? [] : ["--no-watch"])]);
  }
}

console.log(`[release] 6/6 Pushed main + ${tag} + ${cliTag}. GitHub Actions (.github/workflows/release.yml) will build CLI, Python wheels, Android AAR, SwiftPM verification, and publish npm/PyPI via OIDC.`);

if (!watch) {
  process.exit(0);
}

if (!hasGh) {
  console.log("[release] `gh` CLI not found; check https://github.com/dpshde/interleaf/actions for release progress.");
  process.exit(0);
}

console.log(`[release] Waiting for Release Interleaf workflow run for ${tag}...`);
let runId = null;
for (let attempt = 0; attempt < 15; attempt++) {
  try {
    const out = capture("gh", [
      "run",
      "list",
      "-R",
      "dpshde/interleaf",
      "--workflow",
      "release.yml",
      "--branch",
      tag,
      "--limit",
      "1",
      "--json",
      "databaseId",
    ]);
    const rows = JSON.parse(out);
    if (Array.isArray(rows) && rows[0]?.databaseId) {
      runId = String(rows[0].databaseId);
      break;
    }
  } catch {
    // retry
  }
  sleepMs(2000);
}

if (!runId) {
  console.log(`[release] Could not locate run yet; check https://github.com/dpshde/interleaf/actions/workflows/release.yml`);
  process.exit(0);
}

console.log(`[release] Watching https://github.com/dpshde/interleaf/actions/runs/${runId} ...`);
run("gh", ["run", "watch", runId, "-R", "dpshde/interleaf", "--exit-status"]);

console.log("\n[release] Verifying live registry parity across GitHub Releases, SwiftPM, npm, PyPI, crates.io, and Maven Central...");
try {
  run("bun", ["run", "scripts/verify-registries.ts", "--version", nextVersion]);
} catch {
  console.log(
    `[release] Some registry caches may still be propagating; re-run 'mise run check:registries -- ${nextVersion}' shortly.`,
  );
}
console.log(`\n[release] Release ${tag} complete in ${fmtElapsed(Date.now() - RELEASE_START_MS)}!`);
