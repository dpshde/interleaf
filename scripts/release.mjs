#!/usr/bin/env node
/**
 * Deterministic Interleaf lockstep release driver (`mise run release -- <patch|minor|major|semver>`).
 *
 * Enforces every invariant mechanically so releases cannot drift or publish half-bumped state:
 *   1. Clean working tree & HEAD === origin/main (via scripts/check-deploy-safe.mjs).
 *   2. Valid next SemVer strictly newer/distinct from current version; tag `v<ver>` unused locally & on origin.
 *   3. Lockstep version bump across Cargo crates, Cargo.lock, packages/interleaf, packages/interleaf-embed
 *      (+ peerDependencies.interleaf), root package.json, LICENSE mirrors, and ios/Interleaf.xcodeproj.
 *   4. Rebuilds WASM & verifies `sync:packages`, `check:v11n`, `check:pkg`, and `check:embed`.
 *   5. Stages ONLY allowlisted release files, refuses if any unexpected dirty file appeared.
 *   6. Commits and pushes `HEAD:main` FIRST; only creates & pushes annotated tag `v<ver>` if `main` succeeds.
 *   7. Optionally watches GitHub Actions `release.yml` (CLI tarballs + OIDC npm publish) and verifies npm versions.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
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
  "crates/Cargo.toml",
  "crates/Cargo.lock",
  "crates/interleaf-import/Cargo.toml",
  "ios/Interleaf.xcodeproj/project.pbxproj",
  "cli/cmd/leaf/main.go",
  "cli/leaf/interleaf_wasm.wasm.gz",
  "cli/internal/bible/search-pack.json.gz",
];

function usage(exitCode = 1) {
  console.error(
    [
      "Usage: mise run release -- <patch|minor|major|X.Y.Z> [--dry-run] [--no-watch]",
      "",
      "Examples:",
      "  mise run release -- patch --dry-run   # preview next patch release without changing git",
      "  mise run release -- patch             # bump, verify, push main + vX.Y.Z, watch CI/npm publish",
      "  mise run release -- minor --no-watch  # bump, verify, push main + vX.Y.0 without blocking on gh watch",
    ].join("\n"),
  );
  process.exit(exitCode);
}

function parseArgs(argv) {
  let spec = null;
  let dryRun = false;
  let watch = true;
  for (const a of argv) {
    if (a === "--dry-run" || a === "-n") dryRun = true;
    else if (a === "--no-watch") watch = false;
    else if (a === "--help" || a === "-h") usage(0);
    else if (!a.startsWith("-") && spec === null) spec = a;
    else {
      console.error(`[release] Unknown or duplicate argument: ${a}`);
      usage(1);
    }
  }
  if (!spec) usage(1);
  return { spec, dryRun, watch };
}

function bumpSemver(current, spec) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current || "");
  if (!m) throw new Error(`Cannot bump non-semver current version: "${current}"`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (spec === "patch") return `${major}.${minor}.${patch + 1}`;
  if (spec === "minor") return `${major}.${minor + 1}.0`;
  if (spec === "major") return `${major + 1}.0.0`;
  return spec;
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    ...opts,
  });
}

function capture(cmd, args) {
  return execFileSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function fail(msg) {
  console.error(`\n[release] ERROR: ${msg}\n`);
  process.exit(1);
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const { spec, dryRun, watch } = parseArgs(process.argv.slice(2));

// 1. Clean working tree & HEAD === origin/main
console.log("[release] 1/6 Checking clean trunk parity with origin/main...");
run("node", ["scripts/check-deploy-safe.mjs"]);

// 2. Compute & validate target version
const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const currentVersion = rootPkg.version;
const nextVersion = bumpSemver(currentVersion, spec);
if (!SEMVER_RE.test(nextVersion)) {
  fail(`Invalid SemVer "${spec}" -> "${nextVersion}" (expected patch | minor | major | X.Y.Z).`);
}
if (nextVersion === currentVersion) {
  fail(`Target version ${nextVersion} matches current version ${currentVersion}.`);
}
const tag = `v${nextVersion}`;

// 3. Ensure tag does not exist locally or on origin
console.log(`[release] 2/6 Checking tag ${tag} is unused locally and on origin...`);
let localTagExists = false;
try {
  capture("git", ["rev-parse", "-q", "--verify", `refs/tags/${tag}`]);
  localTagExists = true;
} catch {
  localTagExists = false;
}
if (localTagExists) {
  fail(`Local tag ${tag} already exists. Choose a newer version instead of reusing tags.`);
}
const remoteTag = capture("git", ["ls-remote", "--tags", "origin", `refs/tags/${tag}`]);
if (remoteTag.length > 0) {
  fail(`Remote tag ${tag} already exists on origin. Choose a newer version instead of force-moving published tags.`);
}

if (dryRun) {
  console.log("");
  console.log(`[release] DRY RUN OK — ready to release ${currentVersion} -> ${nextVersion} (${tag})`);
  console.log("  Will update lockstep files:");
  for (const rel of ALLOWED_RELEASE_PATHS) {
    if (fs.existsSync(path.join(ROOT, rel))) {
      console.log(`    - ${rel}`);
    }
  }
  console.log("  Will verify: mise run sync:packages ::: check:v11n ::: check:pkg ::: check:embed ::: check:python ::: check:android-jni (+ check:swift on macOS)");
  console.log(`  Will push:   origin/main, then annotated tag ${tag} (triggers .github/workflows/release.yml -> CLI + npm + Python wheels + SwiftPM XCFramework + Android AAR)`);
  console.log("");
  process.exit(0);
}

// 4. Bump versions in lockstep & verify WASM + single-source + native packages
console.log(`[release] 3/6 Bumping all packages ${currentVersion} -> ${nextVersion}...`);
run("node", ["scripts/sync-packages.mjs", "--version", nextVersion]);

let builtSwiftZip = null;
if (process.platform === "darwin") {
  let hasXcodebuild = false;
  try {
    capture("xcodebuild", ["-version"]);
    hasXcodebuild = true;
  } catch {
    hasXcodebuild = false;
  }
  if (hasXcodebuild) {
    console.log("[release] Building universal Apple InterleafCore.xcframework.zip & stamping exact SHA-256 into Package.swift...");
    run("bash", ["scripts/build-swift-xcframework.sh", "--release"]);
    const shaFile = path.join(ROOT, "packages/swift/dist/InterleafCore.xcframework.zip.sha256");
    const checksum = fs.readFileSync(shaFile, "utf8").trim().split(/\s+/)[0];
    run("node", ["scripts/sync-packages.mjs", "--swift-checksum", checksum]);
    builtSwiftZip = path.join(ROOT, "packages/swift/dist/InterleafCore.xcframework.zip");
  }
}

console.log("[release] 4/6 Rebuilding WASM and verifying lockstep, npm, Python, SwiftPM & Android JNI...");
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
];
if (builtSwiftZip) {
  verifyTasks.push(":::", "check:swift");
}
run("mise", verifyTasks);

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
run("git", ["commit", "-m", `chore: release ${tag}`]);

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
run("git", ["push", "origin", tag]);

let hasGh = false;
try {
  capture("gh", ["--version"]);
  hasGh = true;
} catch {
  hasGh = false;
}

if (builtSwiftZip && hasGh) {
  const shaPath = `${builtSwiftZip}.sha256`;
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
      "--generate-notes",
    ]);
  }
}

console.log(`[release] 6/6 Pushed main + ${tag}. GitHub Actions (.github/workflows/release.yml) will build CLI, Python wheels, Android AAR, SwiftPM verification, and publish npm/PyPI via OIDC.`);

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

console.log("\n[release] Verifying published npm registry versions...");
for (const pkgName of ["interleaf", "interleaf-embed"]) {
  try {
    const liveVer = capture("npm", ["view", pkgName, "version"]);
    console.log(`  ${pkgName}@${liveVer}`);
  } catch {
    console.log(`  ${pkgName}: registry metadata propagating (check npm view ${pkgName} version shortly)`);
  }
}
console.log(`\n[release] Release ${tag} complete!`);
