#!/usr/bin/env node
/**
 * Generates (and optionally publishes) the standalone Obsidian Community Plugins
 * repository (`dpshde/obsidian-interleaf`) from the single-source monorepo directory
 * `editors/obsidian/`.
 *
 * Usage:
 *   node scripts/sync-obsidian-repo.mjs --out <dir>
 *   node scripts/sync-obsidian-repo.mjs --publish [--repo dpshde/obsidian-interleaf] [--assets-dir editors/obsidian/dist]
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
  let assetsDir = path.join(OBS_DIR, "dist");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") outDir = path.resolve(argv[++i] ?? "");
    else if (a.startsWith("--out=")) outDir = path.resolve(a.slice("--out=".length));
    else if (a === "--publish") publish = true;
    else if (a === "--repo") repo = argv[++i] ?? repo;
    else if (a.startsWith("--repo=")) repo = a.slice("--repo=".length);
    else if (a === "--assets-dir") assetsDir = path.resolve(argv[++i] ?? "");
    else if (a.startsWith("--assets-dir=")) assetsDir = path.resolve(a.slice("--assets-dir=".length));
    else throw new Error(`Unknown flag: ${a}`);
  }
  return { outDir, publish, repo, assetsDir };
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
  throw new Error("Missing node_modules/interleaf/interleaf_wasm.wasm — run npm install first.");
}
const wasmGzB64 = zlib.gzipSync(fs.readFileSync(wasmSrcPath), { level: 9 }).toString("base64");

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

function publishToMirror(repo, assetsDir) {
  for (const asset of ["main.js", "manifest.json", "styles.css"]) {
    const p = path.join(assetsDir, asset);
    if (!fs.existsSync(p)) {
      throw new Error(`Missing built Obsidian release asset: ${p} (run editors/obsidian/build.mjs first)`);
    }
  }
  const builtManifest = JSON.parse(fs.readFileSync(path.join(assetsDir, "manifest.json"), "utf8"));
  const srcManifest = JSON.parse(fs.readFileSync(path.join(OBS_DIR, "manifest.json"), "utf8"));
  if (builtManifest.version !== srcManifest.version) {
    throw new Error(
      `Built manifest version (${builtManifest.version}) != source manifest version (${srcManifest.version})`,
    );
  }
  const ver = srcManifest.version;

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

    // Obsidian requires bare semver tag (X.Y.Z, NO 'v' prefix) matching manifest.json
    const existingTag = runCapture("git", ["tag", "-l", ver], { cwd: tmpDir });
    if (!existingTag) {
      run("git", ["tag", "-a", ver, "-m", `Interleaf for Obsidian ${ver}`], { cwd: tmpDir });
      run("git", ["push", "origin", `refs/tags/${ver}`], { cwd: tmpDir });
    }

    const assetPaths = [
      path.join(assetsDir, "main.js"),
      path.join(assetsDir, "manifest.json"),
      path.join(assetsDir, "styles.css"),
    ];
    const releaseExists = (() => {
      try {
        execFileSync("gh", ["release", "view", ver, "-R", repo], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    })();

    if (releaseExists) {
      run("gh", ["release", "upload", ver, ...assetPaths, "-R", repo, "--clobber"]);
    } else {
      const notes = [
        `Interleaf for Obsidian **${ver}** (built from [\`dpshde/interleaf@v${ver}\`](https://github.com/dpshde/interleaf/releases/tag/v${ver})).`,
        "",
        "- 3-file offline bundle (`main.js`, `manifest.json`, `styles.css`) powered by single-source Rust/WASM `interleaf`.",
        "- Canon Reading View + native CodeMirror 6 Source Mode + optional `route.bible` / Interleaf Worker sync.",
      ].join("\n");
      run("gh", [
        "release",
        "create",
        ver,
        ...assetPaths,
        "-R",
        repo,
        "--title",
        ver,
        "--notes",
        notes,
      ]);
    }

    console.log(`Published ${repo} release ${ver} (main.js, manifest.json, styles.css).`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const { outDir, publish, repo, assetsDir } = parseArgs(process.argv.slice(2));
  if (publish) {
    publishToMirror(repo, assetsDir);
  } else if (outDir) {
    const info = stageStandaloneObsidianRepo(outDir);
    console.log(`Staged standalone Obsidian plugin repo (${info.version}) -> ${outDir}`);
  } else {
    console.error("Usage: node scripts/sync-obsidian-repo.mjs --out <dir> | --publish [--repo owner/name]");
    process.exit(1);
  }
}
