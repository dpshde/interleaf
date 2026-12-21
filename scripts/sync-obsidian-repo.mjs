#!/usr/bin/env node
/**
 * Generates (and optionally publishes) the standalone Obsidian Community Plugins
 * repository (`dpshde/obsidian-interleaf`) from the single-source monorepo directory
 * `editors/obsidian/`, complete with deterministic `package-lock.json` and a GitHub
 * Actions release workflow that builds + cryptographically attests (`actions/attest-build-provenance`)
 * `main.js`, `manifest.json`, and `styles.css`.
 *
 * Usage:
 *   node scripts/sync-obsidian-repo.mjs --out <dir>
 *   node scripts/sync-obsidian-repo.mjs --publish [--repo dpshde/obsidian-interleaf]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = process.cwd();
const OBS_DIR = path.join(ROOT, "editors/obsidian");

function parseArgs(argv) {
  let outDir = null;
  let publish = false;
  let repo = process.env.OBSIDIAN_MIRROR_REPO || "dpshde/obsidian-interleaf";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") outDir = path.resolve(argv[++i] ?? "");
    else if (a.startsWith("--out=")) outDir = path.resolve(a.slice("--out=".length));
    else if (a === "--publish") publish = true;
    else if (a === "--repo") repo = argv[++i] ?? repo;
    else if (a.startsWith("--repo=")) repo = a.slice("--repo=".length);
    else if (a === "--assets-dir") i++; // Ignored: mirror workflow builds & attests assets directly
    else if (a.startsWith("--assets-dir=")) continue;
    else throw new Error(`Unknown flag: ${a}`);
  }
  return { outDir, publish, repo };
}

function buildStandaloneBuildMjs() {
  return `import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import esbuild from "esbuild";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const wasmSrcPath = path.join(DIR, "node_modules/interleaf/interleaf_wasm.wasm");
if (!fs.existsSync(wasmSrcPath)) {
  throw new Error("Missing node_modules/interleaf/interleaf_wasm.wasm — run npm ci first.");
}
const wasmGz = zlib.gzipSync(fs.readFileSync(wasmSrcPath), { level: 9 });
// Zero gzip mtime (bytes 4..7) & OS byte (byte 9) for cross-OS byte-for-byte reproducibility
wasmGz[4] = 0;
wasmGz[5] = 0;
wasmGz[6] = 0;
wasmGz[7] = 0;
wasmGz[9] = 0xff;
const wasmGzB64 = wasmGz.toString("base64");

const outFile = path.join(DIR, "main.js");
await esbuild.build({
  entryPoints: [path.join(DIR, "src/main.ts")],
  bundle: true,
  platform: "browser",
  format: "cjs",
  target: "es2022",
  minify: true,
  external: [
    "obsidian",
    "@codemirror/autocomplete",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
  ],
  outfile: outFile,
});

const rawBundle = fs.readFileSync(outFile, "utf8").replace(/\\bimport\\.meta\\?\\.\\s*env\\b/g, "undefined");
if (/\\bimport\\.meta\\b/.test(rawBundle)) {
  throw new Error(\`Unexpected import.meta remaining in CJS bundle \${outFile}\`);
}
const finalBundle = \`const __INTERLEAF_WASM_GZ_B64__=\${JSON.stringify(wasmGzB64)};\\n\${rawBundle}\`;
fs.writeFileSync(outFile, finalBundle, "utf8");
console.log(
  \`Built Interleaf for Obsidian -> main.js (\${(Buffer.byteLength(finalBundle) / 1024).toFixed(0)} KB incl. embedded WASM)\`,
);
`;
}

function buildMirrorReleaseWorkflowYml() {
  return `name: Release Obsidian Plugin

on:
  push:
    tags:
      - "[0-9]+.[0-9]+.[0-9]+"
  workflow_dispatch:

permissions:
  contents: write
  id-token: write
  attestations: write

jobs:
  release:
    name: Build, attest & release Obsidian assets
    runs-on: ubuntu-latest
    timeout-minutes: 10

    steps:
      - name: Checkout repository
        uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4

      - name: Setup Node.js
        uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4
        with:
          node-version: "22"
          cache: "npm"

      - name: Install dependencies (locked)
        run: npm ci

      - name: Verify manifest, versions & TypeScript types
        run: |
          VER="$(node -p "JSON.parse(require('fs').readFileSync('manifest.json','utf8')).version")"
          if [ "\${GITHUB_REF_TYPE}" = "tag" ] && [ "\${GITHUB_REF_NAME}" != "\${VER}" ]; then
            echo "Tag \${GITHUB_REF_NAME} != manifest.json version \${VER}" >&2
            exit 1
          fi
          npm run typecheck

      - name: Build deterministic main.js
        run: npm run build

      - name: Attest build provenance (SLSA) for release assets
        uses: actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4.2.2
        with:
          subject-path: |
            main.js
            manifest.json
            styles.css

      - name: Publish GitHub Release
        if: github.ref_type == 'tag'
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          TAG="\${GITHUB_REF_NAME}"
          if gh release view "\$TAG" -R "\${GITHUB_REPOSITORY}" >/dev/null 2>&1; then
            gh release upload "\$TAG" main.js manifest.json styles.css -R "\${GITHUB_REPOSITORY}" --clobber
          else
            gh release create "\$TAG" main.js manifest.json styles.css \\
              -R "\${GITHUB_REPOSITORY}" \\
              --title "\$TAG" \\
              --notes "Interleaf for Obsidian **\${TAG}** (reproducibly built & attested from [\`dpshde/interleaf@v\${TAG}\`](https://github.com/dpshde/interleaf/releases/tag/v\${TAG}))."
          fi
`;
}

export function stageStandaloneObsidianRepo(targetDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(OBS_DIR, "manifest.json"), "utf8"));
  const versions = JSON.parse(fs.readFileSync(path.join(OBS_DIR, "versions.json"), "utf8"));
  const ver = manifest.version;
  if (!ver || versions[ver] !== manifest.minAppVersion) {
    throw new Error(
      `editors/obsidian/versions.json missing entry "${ver}": "${manifest.minAppVersion}"`,
    );
  }

  fs.mkdirSync(targetDir, { recursive: true });
  for (const entry of fs.readdirSync(targetDir)) {
    if (entry === ".git") continue;
    fs.rmSync(path.join(targetDir, entry), { recursive: true, force: true });
  }

  for (const [src, relDest] of [
    [path.join(OBS_DIR, "manifest.json"), "manifest.json"],
    [path.join(OBS_DIR, "versions.json"), "versions.json"],
    [path.join(OBS_DIR, "styles.css"), "styles.css"],
    [path.join(OBS_DIR, "README.md"), "README.md"],
    [path.join(OBS_DIR, "tsconfig.json"), "tsconfig.json"],
    [path.join(ROOT, "LICENSE"), "LICENSE"],
  ]) {
    fs.copyFileSync(src, path.join(targetDir, relDest));
  }

  fs.writeFileSync(
    path.join(targetDir, ".gitignore"),
    ["node_modules/", "dist/", "main.js", ".DS_Store", ""].join("\n"),
    "utf8",
  );

  const standalonePkg = {
    name: "obsidian-interleaf",
    version: ver,
    description: manifest.description,
    license: "MIT",
    type: "module",
    repository: {
      type: "git",
      url: "https://github.com/dpshde/interleaf.git",
      directory: "editors/obsidian",
    },
    scripts: {
      build: "node ./build.mjs",
      typecheck: "tsc --noEmit",
    },
    dependencies: {
      interleaf: ver,
    },
    devDependencies: {
      esbuild: "^0.25.0",
      typescript: "^5.8.3",
    },
  };
  fs.writeFileSync(
    path.join(targetDir, "package.json"),
    JSON.stringify(standalonePkg, null, 2) + "\n",
    "utf8",
  );
  fs.writeFileSync(path.join(targetDir, "build.mjs"), buildStandaloneBuildMjs(), "utf8");

  const wfDir = path.join(targetDir, ".github/workflows");
  fs.mkdirSync(wfDir, { recursive: true });
  fs.writeFileSync(path.join(wfDir, "release.yml"), buildMirrorReleaseWorkflowYml(), "utf8");

  const srcOut = path.join(targetDir, "src");
  fs.mkdirSync(srcOut, { recursive: true });
  for (const f of fs.readdirSync(path.join(OBS_DIR, "src"))) {
    if (!f.endsWith(".ts")) continue;
    const raw = fs.readFileSync(path.join(OBS_DIR, "src", f), "utf8");
    const rewritten = raw.replaceAll("../../../packages/interleaf/index.js", "interleaf");
    fs.writeFileSync(path.join(srcOut, f), rewritten, "utf8");
  }

  return { version: ver, minAppVersion: manifest.minAppVersion };
}

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: "inherit", ...opts });
}

function runCapture(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", ...opts }).trim();
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForNpmInterleaf(version, maxWaitMs = 300_000) {
  const deadline = Date.now() + maxWaitMs;
  while (true) {
    try {
      const live = runCapture("npm", ["view", `interleaf@${version}`, "version"], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (live === version) return;
    } catch {
      // Still propagating on npm CDN
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for interleaf@${version} to become available on npm.`);
    }
    console.log(`Waiting for interleaf@${version} on npm registry...`);
    sleepMs(8000);
  }
}

function publishToMirror(repo) {
  const srcManifest = JSON.parse(fs.readFileSync(path.join(OBS_DIR, "manifest.json"), "utf8"));
  const ver = srcManifest.version;
  waitForNpmInterleaf(ver);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "obsidian-interleaf-"));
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

    stageStandaloneObsidianRepo(tmpDir);
    run(
      "npm",
      ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: tmpDir },
    );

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
      run("git", ["commit", "-m", `Release ${ver}`], { cwd: tmpDir, env: gitEnv });
      run("git", ["push", "-u", "origin", "main"], { cwd: tmpDir });
    } else {
      console.log(`${repo} main already matches editors/obsidian at ${ver}.`);
    }

    // Obsidian requires bare semver tag (X.Y.Z, NO 'v' prefix) matching manifest.json;
    // pushing the tag triggers dpshde/obsidian-interleaf's release.yml to build, attest, and publish assets.
    const existingTag = runCapture("git", ["tag", "-l", ver], { cwd: tmpDir });
    if (!existingTag) {
      run("git", ["tag", "-a", ver, "-m", `Interleaf for Obsidian ${ver}`], { cwd: tmpDir });
      run("git", ["push", "origin", `refs/tags/${ver}`], { cwd: tmpDir });
    }

    console.log(`Pushed ${repo} tag ${ver}; watching attested GitHub Actions release workflow...`);
    let runId = "";
    for (let attempt = 0; attempt < 15; attempt++) {
      sleepMs(3000);
      const raw = runCapture(
        "gh",
        [
          "run",
          "list",
          "-R",
          repo,
          "--workflow=release.yml",
          "--limit=5",
          "--json=databaseId,headBranch,status",
        ],
      );
      const runs = JSON.parse(raw);
      const hit = runs.find((r) => r.headBranch === ver);
      if (hit) {
        runId = String(hit.databaseId);
        break;
      }
    }
    if (!runId) {
      throw new Error(`Could not locate release.yml workflow run for ${repo}@${ver}`);
    }
    run("gh", ["run", "watch", runId, "-R", repo, "--exit-status"]);
    console.log(`Published & attested ${repo} release ${ver} (main.js, manifest.json, styles.css).`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const { outDir, publish, repo } = parseArgs(process.argv.slice(2));
  if (publish) {
    publishToMirror(repo);
  } else if (outDir) {
    const info = stageStandaloneObsidianRepo(outDir);
    console.log(`Staged standalone Obsidian plugin repo (${info.version}) -> ${outDir}`);
  } else {
    console.error("Usage: node scripts/sync-obsidian-repo.mjs --out <dir> | --publish [--repo owner/name]");
    process.exit(1);
  }
}
