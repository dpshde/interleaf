#!/usr/bin/env node
/**
 * Smart Cloudflare Workers + Container deploy wrapper (`node scripts/cf-deploy.mjs`).
 *
 * Computes a deterministic content hash `ql-<sha12>` over all inputs of
 * `containers/library-ql/Dockerfile`. When that exact tag already exists in the
 * Cloudflare managed container registry, passes `INTERLEAF_CONTAINER_IMAGE` to
 * `cloudflare.config.ts` so `cf deploy` / `@cloudflare/vite-plugin` skips Docker
 * compilation, GitHub library sharding, image upload, and live container restarts
 * (~2m11s -> ~15s on every non-container push).
 *
 * When container inputs DO change, builds & pushes `interleaf-blood-ql:ql-<sha12>`
 * once and deploys against that content-addressed tag so all subsequent builds hit cache.
 */

import { execFile, execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const CONTAINER_NAME = "interleaf-blood-ql";
const DOCKERFILE_REL = "containers/library-ql/Dockerfile";

const CONTAINER_INPUTS = [
  DOCKERFILE_REL,
  "crates/Cargo.toml",
  "crates/Cargo.lock",
  "crates/interleaf-core",
  "crates/interleaf-library-server",
  "src/data/corpus.json",
];

function collectFiles(relPath, out) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return;
  const st = fs.statSync(full);
  if (st.isFile()) {
    out.push(relPath);
    return;
  }
  if (!st.isDirectory()) return;
  const entries = fs.readdirSync(full).sort();
  for (const name of entries) {
    if (name === "target" || name === ".DS_Store") continue;
    collectFiles(path.posix.join(relPath, name), out);
  }
}

export function computeContainerTag() {
  const files = [];
  for (const entry of CONTAINER_INPUTS) {
    collectFiles(entry, files);
  }
  files.sort();
  const h = crypto.createHash("sha256");
  for (const rel of files) {
    h.update(rel);
    h.update("\0");
    h.update(fs.readFileSync(path.join(ROOT, rel)));
    h.update("\0");
  }
  return `ql-${h.digest("hex").slice(0, 12)}`;
}

function parseJsonStdout(raw) {
  const idx = Math.min(
    ...[raw.indexOf("["), raw.indexOf("{")].filter((n) => n >= 0),
  );
  if (!Number.isFinite(idx)) return null;
  try {
    return JSON.parse(raw.slice(idx));
  } catch {
    return null;
  }
}

function cfRunner() {
  const localBin = path.join(ROOT, "node_modules/.bin/cf");
  if (fs.existsSync(localBin)) return { cmd: localBin, prefix: [] };
  return { cmd: "bunx", prefix: ["cf"] };
}

async function queryCloudflareContainerState() {
  const { cmd, prefix } = cfRunner();
  try {
    const [appsRes, imgsRes] = await Promise.all([
      execFileAsync(cmd, [...prefix, "containers", "applications", "list", "--quiet"], {
        cwd: ROOT,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 20000,
      }),
      execFileAsync(cmd, [...prefix, "containers", "images", "list", "--quiet"], {
        cwd: ROOT,
        maxBuffer: 16 * 1024 * 1024,
        timeout: 20000,
      }),
    ]);
    const apps = parseJsonStdout(appsRes.stdout);
    const imgs = parseJsonStdout(imgsRes.stdout);
    const app = Array.isArray(apps) ? apps.find((a) => a?.name === CONTAINER_NAME) : null;
    const imgRepo = Array.isArray(imgs) ? imgs.find((r) => r?.name === CONTAINER_NAME) : null;
    const envAccount = process.env.CLOUDFLARE_ACCOUNT_ID?.trim() ?? "";
    const rawAccount = typeof app?.account_id === "string" ? app.account_id : envAccount;
    const accountId = /^[a-f0-9]{32}$/i.test(rawAccount) ? rawAccount : null;
    const tags = new Set(Array.isArray(imgRepo?.tags) ? imgRepo.tags.map(String) : []);
    return { accountId, tags };
  } catch (err) {
    console.warn(
      `[cf-deploy] Registry cache probe skipped (${err instanceof Error ? err.message : String(err)}); falling back to standard cf deploy.`,
    );
    return { accountId: null, tags: new Set() };
  }
}

function runInherited(cmd, args, extraEnv = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ...extraEnv },
  });
  if (res.error) throw res.error;
  if (res.status !== 0) process.exit(res.status ?? 1);
}

async function main() {
  const args = process.argv.slice(2);
  const tag = computeContainerTag();

  if (args.includes("--hash")) {
    console.log(tag);
    return;
  }

  const { cmd, prefix } = cfRunner();
  const deployArgs = [...prefix, "deploy", ...args];

  if (process.env.INTERLEAF_DISABLE_CONTAINER === "1" || process.env.INTERLEAF_CONTAINER_IMAGE?.trim()) {
    runInherited(cmd, deployArgs);
    return;
  }

  const t0 = Date.now();
  const { accountId, tags } = await queryCloudflareContainerState();
  if (!accountId) {
    runInherited(cmd, deployArgs);
    return;
  }

  const localTag = `${CONTAINER_NAME}:${tag}`;
  const registryRef = `registry.cloudflare.com/${accountId}/${CONTAINER_NAME}:${tag}`;

  const trueBin = fs.existsSync("/usr/bin/true") ? "/usr/bin/true" : fs.existsSync("/bin/true") ? "/bin/true" : null;
  const cacheHitEnv = {
    INTERLEAF_CONTAINER_IMAGE: registryRef,
    ...(trueBin ? { WRANGLER_DOCKER_BIN: trueBin } : {}),
  };

  if (tags.has(tag)) {
    console.log(
      `[cf-deploy] Container cache HIT (${localTag}) in ${Date.now() - t0}ms — skipping Docker build & image push.`,
    );
    runInherited(cmd, deployArgs, cacheHitEnv);
    return;
  }

  console.log(
    `[cf-deploy] Container cache MISS (${localTag}) — building & pushing once for future deploys...`,
  );
  try {
    execFileSync("docker", ["--version"], { stdio: "ignore" });
  } catch {
    console.warn("[cf-deploy] Docker CLI not available — falling back to standard cf deploy.");
    runInherited(cmd, deployArgs);
    return;
  }

  const dockerBuildArgs = [
    "build",
    "--load",
    "--platform",
    "linux/amd64",
    "--provenance=false",
    ...(process.env.WRANGLER_CI_OVERRIDE_NETWORK_MODE_HOST ? ["--network", "host"] : []),
    "-f",
    DOCKERFILE_REL,
    "-t",
    localTag,
    ".",
  ];
  runInherited("docker", dockerBuildArgs);
  runInherited(cmd, [...prefix, "containers", "push", "--tag", localTag]);
  runInherited(cmd, deployArgs, cacheHitEnv);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
