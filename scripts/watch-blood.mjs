#!/usr/bin/env node
/**
 * Interleaf × Blood Lang Continuous Watch & Learning Radar
 *
 * Tracks upstream https://github.com/anomalyco/blood (releases + default branch commits)
 * against Interleaf's ADR 0014 / ADR 0015 graduation gates and backportable Rust core
 * performance learnings. Read-only by default; never mutates tracked files in this repo.
 *
 * Usage:
 *   node scripts/watch-blood.mjs [--json] [--limit 200] [--since <tag|sha>] [--upgrade] [--bench]
 *   mise run blood:watch
 *   mise run blood:watch -- --json
 *   mise run blood:watch -- --upgrade [--bench]
 */

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const UPSTREAM_REPO = "anomalyco/blood";
const UPSTREAM_URL = `https://github.com/${UPSTREAM_REPO}`;
const ADR_BASELINE_VERSION = "0.0.19";

function parseArgs(argv) {
  const opts = {
    json: false,
    limit: 200,
    since: null,
    upgrade: false,
    bench: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "--upgrade") opts.upgrade = true;
    else if (a === "--bench") opts.bench = true;
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--limit" && argv[i + 1]) {
      opts.limit = Math.max(10, Math.min(500, Number.parseInt(argv[++i], 10) || 200));
    } else if (a.startsWith("--limit=")) {
      opts.limit = Math.max(10, Math.min(500, Number.parseInt(a.slice(8), 10) || 200));
    } else if (a === "--since" && argv[i + 1]) {
      opts.since = argv[++i];
    } else if (a.startsWith("--since=")) {
      opts.since = a.slice(8);
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return opts;
}

function parseSemver(v) {
  const clean = String(v ?? "").replace(/^v/, "").split("-")[0];
  const parts = clean.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length < 3 || parts.some(Number.isNaN)) return null;
  return parts.slice(0, 3);
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return String(a).localeCompare(String(b));
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function detectLocalCanary() {
  const canaryDir = path.resolve(
    process.env.INTERLEAF_BLOOD_DIR || path.join(REPO_ROOT, "..", "interleaf-blood"),
  );
  const exists = fs.existsSync(canaryDir);
  const toolchainDir = path.join(canaryDir, ".toolchain");
  const installedVersions = [];
  if (fs.existsSync(toolchainDir)) {
    for (const entry of fs.readdirSync(toolchainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const m = /^blood-(\d+\.\d+\.\d+(?:-[^\s]+)?)$/.exec(entry.name);
      if (!m) continue;
      const bin = path.join(toolchainDir, entry.name, "blood");
      if (fs.existsSync(bin)) installedVersions.push(m[1]);
    }
  }
  installedVersions.sort(compareSemver);
  const latestInstalled = installedVersions.at(-1) ?? null;
  return {
    canaryDir,
    exists,
    toolchainDir,
    installedVersions,
    activeVersion: latestInstalled ?? ADR_BASELINE_VERSION,
    detectedFromToolchain: latestInstalled !== null,
  };
}

let useGhCli = null;
function hasAuthenticatedGh() {
  if (useGhCli !== null) return useGhCli;
  const res = spawnSync("gh", ["auth", "status"], { stdio: "ignore" });
  useGhCli = res.status === 0;
  return useGhCli;
}

async function githubJson(apiPath) {
  if (hasAuthenticatedGh()) {
    const out = execFileSync("gh", ["api", apiPath], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return JSON.parse(out);
  }
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "interleaf-blood-watch",
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`https://api.github.com/${apiPath}`, { headers });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`GitHub API ${apiPath} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return res.json();
}

async function fetchRecentCommits(branch, limit) {
  const commits = [];
  const perPage = Math.min(100, limit);
  const pages = Math.ceil(limit / perPage);
  for (let page = 1; page <= pages; page++) {
    const batch = await githubJson(
      `repos/${UPSTREAM_REPO}/commits?sha=${encodeURIComponent(branch)}&per_page=${perPage}&page=${page}`,
    );
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const c of batch) {
      commits.push({
        sha: c.sha.slice(0, 7),
        fullSha: c.sha,
        date: (c.commit?.author?.date || c.commit?.committer?.date || "").slice(0, 10),
        subject: (c.commit?.message || "").split("\n")[0].trim(),
        url: c.html_url,
      });
      if (commits.length >= limit) break;
    }
    if (batch.length < perPage || commits.length >= limit) break;
  }
  return commits;
}

/**
 * Classify upstream Blood commits against Interleaf's ADR 0014 / ADR 0015 radar.
 */
const RADAR_RULES = [
  {
    bucket: "gateB",
    label: "Gate B — Single-Source Core (WASM / LTO / Staticlib / Mobile / ABI)",
    pattern:
      /\b(wasm32?|lto|staticlib|xcframework|android|ndk|jni|ios|darwin|apple ld|@export|c-abi|cdylib|opt[- ]?[sz]|--opt\s+[sz]|icf|addrsig|inlinehint|ffi)\b/i,
  },
  {
    bucket: "gateA",
    label: "Gate A — CLI/TUI Beachhead (TLS / Crypto / TUI / HTTP / Release Targets)",
    pattern:
      /\b(tls|crypto|x509|pkce|oauth|https|wss|websocket|pkg\/tui|\btui\b|terminal|cross-compil|sysroot|release.*tarball)\b/i,
  },
  {
    bucket: "perfLearnings",
    label: "Backportable Compiler / Runtime / Perf Learnings (Rust core & extract.rs)",
    pattern:
      /^perf\((emit|llvm|std|std\/rt|simd|slice|str|vec|json|parse|hash|alloc|slab|bytes|text|compress|regex|prove)\b|\b(simd|sdot|f32x4|u8x32|i8x16|sso|small.?str|slab_grow|str_push|swar|fast.?path|zero.?copy|alloc)\b/i,
  },
];

function classifyCommits(commits) {
  const buckets = { gateB: [], gateA: [], perfLearnings: [] };
  const seenPerBucket = { gateB: new Set(), gateA: new Set(), perfLearnings: new Set() };

  for (const commit of commits) {
    // Skip pure test/chore noise unless explicitly perf/feat/fix/docs on core signals
    const isNoise = /^(test|chore|style)\(/i.test(commit.subject);
    for (const rule of RADAR_RULES) {
      if (isNoise && rule.bucket === "perfLearnings") continue;
      if (rule.pattern.test(commit.subject) && !seenPerBucket[rule.bucket].has(commit.sha)) {
        seenPerBucket[rule.bucket].add(commit.sha);
        buckets[rule.bucket].push(commit);
      }
    }
  }
  return buckets;
}

function inspectReleaseAssets(assets) {
  const names = (assets || []).map((a) => a.name);
  return {
    names,
    hasLinuxArm64: names.some((n) => /linux-arm64\.tar\.gz$/i.test(n)),
    hasLinuxX64: names.some((n) => /linux-x86_64\.tar\.gz$/i.test(n)),
    hasMacosArm64: names.some((n) => /macos-arm64\.tar\.gz$/i.test(n)),
    hasMacosX64: names.some((n) => /macos-x86_64\.tar\.gz$/i.test(n)),
    hasUpgradeMd: names.includes("UPGRADE.md"),
    hasApiDiff: names.includes("api-diff.txt"),
    hasChecksums: names.includes("SHA256SUMS.txt"),
  };
}

function currentPlatformAsset(version) {
  const clean = version.replace(/^v/, "");
  const plat = process.platform;
  const arch = process.arch;
  if (plat === "darwin" && arch === "arm64") return `blood-${clean}-macos-arm64.tar.gz`;
  if (plat === "darwin" && arch === "x64") return `blood-${clean}-macos-x86_64.tar.gz`;
  if (plat === "linux" && arch === "arm64") return `blood-${clean}-linux-arm64.tar.gz`;
  if (plat === "linux" && arch === "x64") return `blood-${clean}-linux-x86_64.tar.gz`;
  throw new Error(`Unsupported host platform for Blood prebuilt tarball: ${plat}/${arch}`);
}

async function downloadBuffer(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": "interleaf-blood-watch" },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

async function upgradeCanaryToolchain(canary, latestRelease, runBench) {
  if (!canary.exists) {
    throw new Error(
      `Local canary directory not found at ${canary.canaryDir}. Set INTERLEAF_BLOOD_DIR or clone/create ../interleaf-blood first.`,
    );
  }
  const tag = latestRelease.tag_name;
  const ver = tag.replace(/^v/, "");
  const targetDir = path.join(canary.toolchainDir, `blood-${ver}`);
  const binPath = path.join(targetDir, "blood");

  if (fs.existsSync(binPath)) {
    console.error(`[blood:watch] blood ${tag} is already installed at ${targetDir}`);
  } else {
    const assetName = currentPlatformAsset(ver);
    const asset = (latestRelease.assets || []).find((a) => a.name === assetName);
    const sumsAsset = (latestRelease.assets || []).find((a) => a.name === "SHA256SUMS.txt");
    if (!asset) {
      throw new Error(
        `Release ${tag} has no matching asset '${assetName}'. Available: ${(latestRelease.assets || []).map((a) => a.name).join(", ")}`,
      );
    }
    if (!sumsAsset) {
      throw new Error(`Release ${tag} is missing SHA256SUMS.txt — refusing unverified download (fail-closed).`);
    }

    console.error(`[blood:watch] Downloading SHA256SUMS.txt and ${assetName} from ${tag}...`);
    const [sumsBuf, tarBuf] = await Promise.all([
      downloadBuffer(sumsAsset.browser_download_url),
      downloadBuffer(asset.browser_download_url),
    ]);

    const sumsText = sumsBuf.toString("utf8");
    const expectedLine = sumsText
      .split(/\r?\n/)
      .find((line) => line.trim().endsWith(` ${assetName}`) || line.trim().endsWith(`*${assetName}`));
    if (!expectedLine) {
      throw new Error(`SHA256SUMS.txt for ${tag} does not list '${assetName}' (fail-closed).`);
    }
    const expectedSha = expectedLine.trim().split(/\s+/)[0].toLowerCase();
    const actualSha = createHash("sha256").update(tarBuf).digest("hex").toLowerCase();
    if (actualSha !== expectedSha) {
      throw new Error(
        `SHA-256 mismatch for ${assetName}: expected ${expectedSha}, got ${actualSha} (fail-closed).`,
      );
    }
    console.error(`[blood:watch] Verified SHA-256: ${actualSha}`);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "interleaf-blood-upgrade-"));
    try {
      const tarFile = path.join(tmpDir, assetName);
      fs.writeFileSync(tarFile, tarBuf);
      fs.mkdirSync(canary.toolchainDir, { recursive: true });
      const extractDir = path.join(tmpDir, "extracted");
      fs.mkdirSync(extractDir, { recursive: true });
      execFileSync("tar", ["-xzf", tarFile, "-C", extractDir], { stdio: "inherit" });

      // Handle either flat archive or single top-level blood-* directory
      const entries = fs.readdirSync(extractDir);
      const srcDir =
        entries.length === 1 && fs.statSync(path.join(extractDir, entries[0])).isDirectory()
          ? path.join(extractDir, entries[0])
          : extractDir;

      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.renameSync(srcDir, targetDir);
      fs.writeFileSync(path.join(canary.toolchainDir, "SHA256SUMS.txt"), sumsBuf);
      if (!fs.existsSync(binPath)) {
        throw new Error(`Extracted ${assetName} did not contain expected binary at ${binPath}`);
      }
      console.error(`[blood:watch] Installed Blood ${tag} -> ${targetDir}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  if (runBench) {
    const script = path.join(canary.canaryDir, "run-versus.sh");
    if (!fs.existsSync(script)) {
      throw new Error(`Missing benchmark harness script: ${script}`);
    }
    console.error(`[blood:watch] Running ${script} with BLOOD_BIN=${binPath}...`);
    execFileSync("bash", [script], {
      stdio: "inherit",
      env: { ...process.env, BLOOD_BIN: binPath },
    });
  }
}

function formatTextReport(report) {
  const lines = [];
  lines.push(`# Blood Lang Watch — ${UPSTREAM_URL}`);
  lines.push("");
  lines.push(`- **Local canary (${report.local.canaryDir}):** ${report.local.exists ? `v${report.local.activeVersion}` : `not present (ADR 0014 baseline v${report.local.activeVersion})`}`);
  lines.push(`- **Latest release:** ${report.latestRelease.tag} (${report.latestRelease.publishedAt.slice(0, 10)}) — ${report.releaseUpdateAvailable ? "**NEW RELEASE AVAILABLE**" : "matches local baseline"}`);
  lines.push(`- **Default branch (\`${report.repo.defaultBranch}\`):** pushed ${report.repo.pushedAt}, **${report.compare.aheadBy} commits ahead** of \`${report.compare.baseRef}\` (scanned latest ${report.scannedCommits} commits)`);

  const a = report.latestRelease.assets;
  const targetFlags = [
    `macos-arm64:${a.hasMacosArm64 ? "yes" : "no"}`,
    `macos-x86_64:${a.hasMacosX64 ? "yes" : "no"}`,
    `linux-arm64:${a.hasLinuxArm64 ? "yes" : "no"}`,
    `linux-x86_64:${a.hasLinuxX64 ? "yes" : "no"}`,
  ].join("  ");
  lines.push(`- **Release tarball matrix (Gate A):** ${targetFlags}`);
  lines.push("");

  for (const rule of RADAR_RULES) {
    const items = report.signals[rule.bucket];
    lines.push(`## ${rule.label} (${items.length})`);
    if (items.length === 0) {
      lines.push(`- *(no matching commits in latest ${report.scannedCommits} \`${report.repo.defaultBranch}\` commits)*`);
    } else {
      for (const c of items.slice(0, 15)) {
        lines.push(`- \`${c.sha}\` (${c.date}) ${c.subject}`);
      }
      if (items.length > 15) {
        lines.push(`- *...and ${items.length - 15} more (run with \`--json\` for full list)*`);
      }
    }
    lines.push("");
  }

  lines.push("## Next Actions");
  if (report.releaseUpdateAvailable) {
    lines.push(`1. Upgrade local canary & verify SHA-256: \`mise run blood:watch -- --upgrade --bench\``);
    lines.push(`2. Review upstream release \`UPGRADE.md\` / \`api-diff.txt\` for ${report.latestRelease.tag} and update \`adr/0014\` / \`adr/0015\` if Gate A or Gate B moved.`);
  } else {
    lines.push(`1. No new Blood release beyond \`${report.latestRelease.tag}\` yet; keep \`dpshde/interleaf\` 100% single-source Rust (\`adr/0003\`, \`adr/0014\`).`);
    lines.push(`2. Inspect any \`perf(emit|std/rt|simd)\` commits above for safe \`#![forbid(unsafe_code)]\` backports into \`crates/interleaf-core\`.`);
  }
  return lines.join("\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage: node scripts/watch-blood.mjs [--json] [--limit 200] [--since <tag|sha>] [--upgrade] [--bench]",
    );
    return;
  }

  const local = detectLocalCanary();
  const [repo, latestRelease] = await Promise.all([
    githubJson(`repos/${UPSTREAM_REPO}`),
    githubJson(`repos/${UPSTREAM_REPO}/releases/latest`),
  ]);

  const baseRef = opts.since || latestRelease.tag_name;
  const defaultBranch = repo.default_branch || "dev";

  const [compare, commits] = await Promise.all([
    githubJson(`repos/${UPSTREAM_REPO}/compare/${encodeURIComponent(baseRef)}...${encodeURIComponent(defaultBranch)}`),
    fetchRecentCommits(defaultBranch, opts.limit),
  ]);

  const releaseUpdateAvailable =
    compareSemver(latestRelease.tag_name, local.activeVersion) > 0;

  if (opts.upgrade) {
    await upgradeCanaryToolchain(local, latestRelease, opts.bench);
  }

  const signals = classifyCommits(commits);
  const report = {
    upstream: UPSTREAM_URL,
    checkedAt: new Date().toISOString(),
    local: {
      canaryDir: local.canaryDir,
      exists: local.exists,
      installedVersions: local.installedVersions,
      activeVersion: local.activeVersion,
      detectedFromToolchain: local.detectedFromToolchain,
    },
    repo: {
      defaultBranch,
      pushedAt: repo.pushed_at,
      stars: repo.stargazers_count,
    },
    latestRelease: {
      tag: latestRelease.tag_name,
      name: latestRelease.name,
      publishedAt: latestRelease.published_at,
      url: latestRelease.html_url,
      assets: inspectReleaseAssets(latestRelease.assets),
    },
    releaseUpdateAvailable,
    compare: {
      baseRef,
      status: compare.status,
      aheadBy: compare.ahead_by,
    },
    scannedCommits: commits.length,
    signals,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatTextReport(report));
  }
}

main().catch((err) => {
  console.error(`[blood:watch] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
