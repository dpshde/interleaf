#!/usr/bin/env node
/**
 * Generates (and optionally publishes) the standalone pure-Blood package repository
 * (`dpshde/leaf-blood`) from the single-source monorepo directory `packages/blood/`,
 * complete with `.gitignore`, `.gitattributes`, and a SHA-256-verified GitHub Actions CI
 * workflow pinned to 40-char Action SHAs.
 *
 * Usage:
 *   node scripts/sync-blood-repo.mjs --out <dir>
 *   node scripts/sync-blood-repo.mjs --publish [--repo dpshde/leaf-blood] [--no-watch]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = process.cwd();
const BLOOD_DIR = path.join(ROOT, "packages/blood");
const BLOOD_CI_VERSION = "0.0.23";
const BLOOD_LINUX_X64_SHA256 = "22bc7b4896607dfc0d69dab91db54416b94367b81646e77d12054f682866ec9a";

function parseArgs(argv) {
  let outDir = null;
  let publish = false;
  let watch = true;
  let repo = process.env.BLOOD_MIRROR_REPO || "dpshde/leaf-blood";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") outDir = path.resolve(argv[++i] ?? "");
    else if (a.startsWith("--out=")) outDir = path.resolve(a.slice("--out=".length));
    else if (a === "--publish") publish = true;
    else if (a === "--no-watch") watch = false;
    else if (a === "--repo") repo = argv[++i] ?? repo;
    else if (a.startsWith("--repo=")) repo = a.slice("--repo=".length);
    else throw new Error(`Unknown flag: ${a}`);
  }
  return { outDir, publish, watch, repo };
}

function readBloodVersion() {
  const manifest = fs.readFileSync(path.join(BLOOD_DIR, "package.blood"), "utf8");
  const m = /version:\s*"([^"]+)"/.exec(manifest);
  if (!m) throw new Error("Could not parse version in packages/blood/package.blood");
  return m[1];
}

function buildMirrorCiWorkflowYml() {
  return `name: CI

on:
  push:
    branches: [main]
    tags: ["v*"]
  pull_request:

permissions:
  contents: read

jobs:
  verify:
    runs-on: ubuntu-latest
    env:
      BLOOD_VERSION: "${BLOOD_CI_VERSION}"
      BLOOD_LINUX_X64_SHA256: "${BLOOD_LINUX_X64_SHA256}"
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4

      - name: Verify tag matches package.blood version
        if: startsWith(github.ref, 'refs/tags/v')
        run: |
          TAG_VER="\${GITHUB_REF_NAME#v}"
          PKG_VER="$(sed -n 's/^[[:space:]]*version:[[:space:]]*"\\([^"]*\\)".*/\\1/p' package.blood | head -n 1)"
          if [ "\${TAG_VER}" != "\${PKG_VER}" ]; then
            echo "Tag v\${TAG_VER} != package.blood version \${PKG_VER}" >&2
            exit 1
          fi

      - name: Install SHA-256 verified Blood toolchain
        run: |
          set -euo pipefail
          ASSET="blood-\${BLOOD_VERSION}-linux-x86_64.tar.gz"
          URL="https://github.com/anomalyco/blood/releases/download/v\${BLOOD_VERSION}/\${ASSET}"
          curl -fsSL "$URL" -o "/tmp/\${ASSET}"
          echo "\${BLOOD_LINUX_X64_SHA256}  /tmp/\${ASSET}" | sha256sum -c -
          mkdir -p /tmp/blood-tc
          tar -xzf "/tmp/\${ASSET}" -C /tmp/blood-tc
          BLOOD_BIN="$(find /tmp/blood-tc -maxdepth 3 -name blood -type f | head -n 1)"
          echo "$(dirname "$BLOOD_BIN")" >> "$GITHUB_PATH"

      - name: Check, test, fuzz, and lint
        run: |
          blood --version
          blood check
          blood test
          blood test -k 'prop:' --fuzz 200 --engine vm
          blood lint
`;
}

export function stageStandaloneBloodRepo(destDir) {
  const version = readBloodVersion();
  fs.mkdirSync(destDir, { recursive: true });

  // Clean existing tracked files except .git
  for (const entry of fs.readdirSync(destDir)) {
    if (entry === ".git") continue;
    fs.rmSync(path.join(destDir, entry), { recursive: true, force: true });
  }

  for (const entry of fs.readdirSync(BLOOD_DIR)) {
    if (entry === ".blood" || entry === "build") continue;
    fs.cpSync(path.join(BLOOD_DIR, entry), path.join(destDir, entry), { recursive: true });
  }

  fs.writeFileSync(path.join(destDir, ".gitignore"), ".blood/\nbuild/\n*.o\n*.a\n*.wasm\n.DS_Store\n", "utf8");
  fs.writeFileSync(path.join(destDir, ".gitattributes"), "*.blood text=auto\n", "utf8");
  const wfDir = path.join(destDir, ".github/workflows");
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, "ci.yml"), buildMirrorCiWorkflowYml(), "utf8");

  return { version };
}

function run(cmd, args, opts = {}) {
  execFileSync(cmd, args, { stdio: "inherit", ...opts });
}

function runCapture(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }).trim();
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function publishToMirror(repo, watch) {
  const ver = readBloodVersion();
  const tag = `v${ver}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "leaf-blood-mirror-"));
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";
  const remoteUrl = token
    ? `https://x-access-token:${token}@github.com/${repo}.git`
    : `https://github.com/${repo}.git`;

  try {
    run("git", ["clone", remoteUrl, tmpDir]);
    const hasMain = (() => {
      try {
        execFileSync("git", ["rev-parse", "--verify", "origin/main"], { cwd: tmpDir, stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    })();
    if (hasMain) {
      run("git", ["checkout", "-B", "main", "origin/main"], { cwd: tmpDir });
    } else {
      run("git", ["checkout", "-B", "main"], { cwd: tmpDir });
    }

    stageStandaloneBloodRepo(tmpDir);

    const status = runCapture("git", ["status", "--porcelain"], { cwd: tmpDir });
    if (status) {
      run("git", ["add", "-A"], { cwd: tmpDir });
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || "Dylan Shade",
        GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || "dpshde@users.noreply.github.com",
        GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || "Dylan Shade",
        GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || "dpshde@users.noreply.github.com",
      };
      run("git", ["commit", "-m", `Release ${tag}`], { cwd: tmpDir, env: gitEnv });
      run("git", ["push", "-u", "origin", "main"], { cwd: tmpDir });
    } else {
      console.log(`${repo} main already matches packages/blood at ${tag}.`);
    }

    const existingTag = runCapture("git", ["tag", "-l", tag], { cwd: tmpDir });
    if (!existingTag) {
      run("git", ["tag", "-a", tag, "-m", `Interleaf .leaf Blood package ${tag}`], { cwd: tmpDir });
      run("git", ["push", "origin", `refs/tags/${tag}`], { cwd: tmpDir });
    }

    if (!watch) {
      console.log(`Synced & tagged ${repo}@${tag} (skipped CI watch).`);
      return;
    }

    console.log(`Pushed ${repo} tag ${tag}; watching CI workflow...`);
    let runId = "";
    for (let attempt = 0; attempt < 15; attempt++) {
      sleepMs(3000);
      try {
        const raw = runCapture("gh", [
          "run",
          "list",
          "-R",
          repo,
          "--workflow=ci.yml",
          "--limit=5",
          "--json=databaseId,headBranch,status",
        ]);
        const runs = JSON.parse(raw);
        const hit = runs.find((r) => r.headBranch === tag) ?? runs.find((r) => r.headBranch === "main");
        if (hit) {
          runId = String(hit.databaseId);
          break;
        }
      } catch {
        // retry while Actions registers workflow run
      }
    }
    if (runId) {
      run("gh", ["run", "watch", runId, "-R", repo, "--exit-status"]);
      console.log(`Verified ${repo}@${tag} CI green.`);
    } else {
      console.log(`Could not locate ci.yml run for ${repo}@${tag} yet; inspect https://github.com/${repo}/actions.`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const { outDir, publish, watch, repo } = parseArgs(process.argv.slice(2));
  if (publish) {
    publishToMirror(repo, watch);
  } else if (outDir) {
    const info = stageStandaloneBloodRepo(outDir);
    console.log(`Staged standalone Blood package repo (v${info.version}) -> ${outDir}`);
  } else {
    console.error("Usage: node scripts/sync-blood-repo.mjs --out <dir> | --publish [--repo owner/name] [--no-watch]");
    process.exit(1);
  }
}
